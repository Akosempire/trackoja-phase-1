// Support notes, platform settings and notification templates. Rewritten from
// add_support_note, list_support_notes, set_platform_setting,
// list_platform_settings, upsert_notification_template and
// list_notification_templates.
import type { RpcHandler } from '../../data/rpc';
import { Tx, all, num, one, uuid, type Args, type Row } from '../kit';
import { asBool, audit, fail, nowOf, pgFmt, pgLength, pgTrim, requirePlatformPermission, text } from './common';

const NOTE_TYPES = ['note', 'support_action', 'suspension', 'reinstatement', 'manual_activation', 'pricing_change', 'contact', 'developer_test'];
const CREDENTIAL = /secret|password|token|api_key|private_key|service_role/i;

/** jsonb_typeof */
function jsonType(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'object') return 'object';
  if (typeof v === 'boolean') return 'boolean';
  if (typeof v === 'number') return 'number';
  return 'string';
}

export const settingsRpcs: Record<string, RpcHandler> = {
  async add_support_note(a, args: Args) {
    const actor = await requirePlatformPermission(a, 'platform:support');
    const body = pgTrim(text(args, 'p_body') ?? '');
    const rawType = text(args, 'p_note_type');
    const noteType = pgTrim(rawType ?? '') || 'note';
    const productKey = text(args, 'p_product_key');
    const orgId = text(args, 'p_org_id');
    if (orgId == null) fail('A business is required');
    if (body === '') fail('A support note body is required');
    if (!NOTE_TYPES.includes(noteType)) fail(`Unsupported note type: ${pgFmt(rawType)}`);
    const org = await one<Row>(a.db, 'SELECT id, is_sandbox FROM organizations WHERE id = ?', [orgId], 'organizations');
    if (!org) fail(`Unknown business: ${orgId}`);
    let productId: string | null = null;
    if (productKey != null && pgTrim(productKey) !== '') {
      productId = (await one<{ id: string }>(a.db, 'SELECT id FROM platform_products WHERE key = ?', [pgTrim(productKey)]))?.id ?? null;
      if (productId == null) fail(`Unknown product: ${productKey}`);
    }

    const id = uuid();
    const tx = new Tx(a.db, actor);
    tx.insert('platform_support_notes', {
      id, org_id: orgId, product_id: productId, admin_user_id: actor, note_type: noteType, body, is_sandbox: org!.is_sandbox === true,
      metadata: { product_key: productKey }, created_at: nowOf(a),
    });
    // the body itself stays out of the audit row: the note is already on the business timeline
    audit(tx, {
      actor, org: orgId, action: 'SUPPORT_NOTE_ADDED', resourceType: 'platform_support_note', resourceId: id, resourceName: noteType,
      details: { note_type: noteType, product_key: productKey, body_length: pgLength(body), is_sandbox: org!.is_sandbox === true },
    });
    await tx.run();
    return one<Row>(a.db, 'SELECT * FROM platform_support_notes WHERE id = ?', [id], 'platform_support_notes');
  },

  async list_support_notes(a, args: Args) {
    const limit = Math.min(Math.max(Math.trunc(num(args, 'p_limit') ?? 50), 1), 500);
    const orgId = text(args, 'p_org_id');
    if (orgId == null) fail('A business is required');
    // support staff see every note; a business owner or member sees their own
    const allowed = (await a.platformCan('platform:support')) || (await a.orgIds()).includes(orgId!) || (await a.ownedOrgIds()).includes(orgId!);
    if (!allowed) fail('Permission denied: platform:support required');
    const rows = await all<Row>(a.db, `SELECT sn.id, sn.note_type, sn.body, u.email AS admin_email, pp.key AS product_key, sn.is_sandbox, sn.created_at
      FROM platform_support_notes sn LEFT JOIN users u ON u.id = sn.admin_user_id LEFT JOIN platform_products pp ON pp.id = sn.product_id
      WHERE sn.org_id = ? ORDER BY sn.created_at DESC LIMIT ?`, [orgId, limit]);
    return rows.map((r) => ({ ...r, is_sandbox: asBool(r.is_sandbox) }));
  },

  async set_platform_setting(a, args: Args) {
    const actor = await requirePlatformPermission(a, 'platform:manage_settings');
    const key = pgTrim(text(args, 'p_key') ?? '');
    if (key === '') fail('A setting key is required');
    const value = args.p_value;
    if (value === undefined || value === null) fail(`A setting value is required for ${key}`);
    // credentials never live in platform_settings
    if (CREDENTIAL.test(key)) fail(`Setting "${key}" looks like a credential. Passwords, tokens, and API keys must stay in server-side secret storage, not in platform_settings`);
    if (CREDENTIAL.test(JSON.stringify(value))) fail(`The value for "${key}" looks like a credential. Credentials must stay in server-side secret storage, not in platform_settings`);
    const setting = await one<Row>(a.db, 'SELECT * FROM platform_settings WHERE key = ?', [key], 'platform_settings');
    // only settings a migration declared may be written
    if (!setting) fail(`Unknown setting: ${key}. Settings are declared by migration before they can be updated`);
    const before = setting!.value;
    if (jsonType(value) !== jsonType(before)) fail(`Setting "${key}" holds a ${jsonType(before)} value and cannot be replaced with a ${jsonType(value)} value`);
    // an object keeps its shape: existing keys may change, new ones may not appear
    if (jsonType(before) === 'object') {
      const unknown = Object.keys(value as Row).filter((k) => !Object.prototype.hasOwnProperty.call(before, k)).sort();
      if (unknown.length) fail(`Setting "${key}" does not define: ${unknown.join(', ')}. Add the option by migration first`);
    }

    const tx = new Tx(a.db, actor);
    tx.update('platform_settings', { value, updated_by: actor }, 'key = ?', key);
    audit(tx, {
      actor, action: 'PLATFORM_SETTING_UPDATED', resourceType: 'platform_setting', resourceName: key,
      changes: { previous: before, new: value }, details: { category: setting!.category },
    });
    await tx.run();
    return one<Row>(a.db, 'SELECT * FROM platform_settings WHERE key = ?', [key], 'platform_settings');
  },

  async list_platform_settings(a) {
    await requirePlatformPermission(a, 'platform:view');
    return all<Row>(a.db, 'SELECT key, value, description, category, updated_at FROM platform_settings ORDER BY category, key', [], 'platform_settings');
  },

  async upsert_notification_template(a, args: Args) {
    const actor = await requirePlatformPermission(a, 'platform:manage_settings');
    const key = pgTrim(text(args, 'p_key') ?? '');
    const name = pgTrim(text(args, 'p_name') ?? '');
    const channelRaw = text(args, 'p_channel');
    const channel = pgTrim(channelRaw ?? '').toLowerCase();
    const subject = pgTrim(text(args, 'p_subject') ?? '') || null;
    const body = pgTrim(text(args, 'p_body') ?? '');
    const statusRaw = args.p_status === undefined ? 'active' : text(args, 'p_status');
    const status = pgTrim(statusRaw ?? 'active').toLowerCase();
    if (key === '') fail('A template key is required');
    if (name === '') fail('A template name is required');
    if (!['email', 'sms', 'in_app'].includes(channel)) fail(`Unsupported channel: ${pgFmt(channelRaw)}. Use email, sms, or in_app`);
    if (!['active', 'inactive'].includes(status)) fail(`Unsupported status: ${pgFmt(statusRaw)}. Use active or inactive`);
    if (body === '') fail(`A template body is required for ${key}`);
    const existing = await one<Row>(a.db, 'SELECT * FROM notification_templates WHERE key = ?', [key]);

    const tx = new Tx(a.db, actor);
    tx.sql(`INSERT INTO notification_templates (id, key, name, channel, subject, body, status, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (key) DO UPDATE SET name = excluded.name, channel = excluded.channel, subject = excluded.subject, body = excluded.body,
        status = excluded.status, updated_by = excluded.updated_by`, uuid(), key, name, channel, subject, body, status, actor);
    // the body stays out of the audit row: it records that the template changed, who changed it and how
    tx.sql(`INSERT INTO audit_logs (actor_id, action, resource_type, resource_id, resource_name, changes, details, status)
      VALUES (?, 'NOTIFICATION_TEMPLATE_SAVED', 'notification_template', (SELECT id FROM notification_templates WHERE key = ?), ?, ?, ?, 'success')`,
    actor, key, key,
    JSON.stringify({
      previous: existing ? { name: existing.name, channel: existing.channel, subject: existing.subject ?? null, status: existing.status } : null,
      new: { name, channel, subject, status },
    }),
    JSON.stringify({ created: !existing }));
    await tx.run();
    return one<Row>(a.db, 'SELECT * FROM notification_templates WHERE key = ?', [key], 'notification_templates');
  },

  async list_notification_templates(a) {
    await requirePlatformPermission(a, 'platform:view');
    return all<Row>(a.db, 'SELECT id, key, name, channel, subject, body, status, updated_at FROM notification_templates ORDER BY channel, key');
  },
};
