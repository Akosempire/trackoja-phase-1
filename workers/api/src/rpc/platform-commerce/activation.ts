// Activation keys and sandbox businesses on the platform dashboard:
// issue_activation_key, revoke_activation_key, list_activation_keys,
// create_sandbox_business, list_sandbox_businesses.
//
// Activation keys are secrets. Postgres kept the key code itself in
// activation_keys.key_code; on D1 that column holds only the SHA-256 of the
// code (activationKeyHash), and the last four characters, which the masked
// listing and the audit trail already showed, sit in metadata.key_last4. The
// full code is returned once, by issue_activation_key, and never stored.
import type { RpcHandler } from '../../data/rpc';
import { Tx, all, fromDb, guardWrite, one, uuid, type Row } from '../kit';
import {
  asBool, audit, boolArg, developerMode, fail, int, needUser, nowOf, pgTrim, requirePlatformPermission, text, uuidArg,
} from './common';

/** The SHA-256 (hex) a key code is stored and looked up by: trimmed and upper-cased first, as redeem_activation_key read it */
export async function activationKeyHash(code: string): Promise<string> {
  const normalised = pgTrim(code).toUpperCase();
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalised));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** '••••-••••-1A2B': only the last group is ever shown after issue */
const masked = (last4: string) => `••••-••••-${last4}`;
/** The last four characters as SQL, for keys hashed here and for any key copied over still in clear */
const LAST4_SQL = "COALESCE(json_extract(ak.metadata, '$.key_last4'), substr(ak.key_code, -4))";

function randomHex(chars: number): string {
  const b = new Uint8Array(Math.ceil(chars / 2));
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('').slice(0, chars);
}

// ---------- activation keys ----------

const issueActivationKey: RpcHandler = async (a, args) => {
  const actor = await requirePlatformPermission(a, 'platform:manage_activation');
  const productKey = text(args, 'p_product_key');
  const planKey = text(args, 'p_plan_key');
  const orgId = uuidArg(args, 'p_org_id');
  const validDays = int(args, 'p_valid_days', 365);
  const paymentReference = text(args, 'p_payment_reference');
  const isSandbox = boolArg(args, 'p_is_sandbox', false);

  if (productKey == null || pgTrim(productKey) === '') fail('A product key is required to issue an activation key');
  if (validDays == null || validDays < 1 || validDays > 3650) fail('Validity must be between 1 and 3650 days');
  // sandbox records are developer-mode only, like every other sandbox surface
  if (isSandbox && !(await developerMode(a))) fail('Developer mode is required to issue sandbox activation keys');

  const product = await one<Row>(a.db, 'SELECT id, key FROM platform_products WHERE key = ?', [pgTrim(productKey!)]);
  if (!product) fail(`Unknown product: ${productKey}`);
  let plan: Row | null = null;
  if (planKey != null && pgTrim(planKey) !== '') {
    plan = await one<Row>(a.db, 'SELECT * FROM product_plans WHERE product_id = ? AND key = ?', [product!.id, pgTrim(planKey)]);
    if (!plan) {
      if (await one(a.db, 'SELECT 1 AS ok FROM product_plans WHERE key = ?', [pgTrim(planKey)])) {
        fail(`Plan ${planKey} belongs to a different product and cannot be issued for ${product!.key}`);
      }
      fail(`Unknown plan ${planKey} for product ${product!.key}`);
    }
  }
  if (orgId != null) {
    const org = await one<Row>(a.db, 'SELECT id, is_sandbox FROM organizations WHERE id = ?', [orgId]);
    if (!org) fail(`Unknown business: ${orgId}`);
    if (isSandbox != null && isSandbox !== Boolean(asBool(org!.is_sandbox))) {
      fail('A sandbox key can only be bound to a sandbox business, and a live key only to a live business');
    }
  }

  // Opaque, groupable code: nothing about the product, plan, business or payment is in it
  const random = randomHex(12).toUpperCase();
  const code = `TOJA-${random.slice(0, 4)}-${random.slice(4, 8)}-${random.slice(8, 12)}`;
  const last4 = code.slice(-4);
  const id = uuid();
  const nowMs = Date.parse(nowOf(a));
  const now = new Date(nowMs).toISOString();
  const validUntil = new Date(nowMs + validDays! * 86_400_000).toISOString();
  const planKeyOf = (plan?.key as string | undefined) ?? null;

  const tx = new Tx(a.db, actor);
  tx.insert('activation_keys', {
    id, key_code: await activationKeyHash(code), product_id: product!.id, plan_id: plan?.id ?? null, org_id: orgId, status: 'issued',
    valid_from: now, valid_until: validUntil, user_limit: plan?.user_limit ?? null, currency: plan?.currency ?? 'NGN',
    payment_reference: paymentReference, issued_by: actor, issued_at: now, is_sandbox: isSandbox,
    metadata: { issued_product_key: product!.key, issued_plan_key: planKeyOf, key_last4: last4 },
  });
  tx.insert('activation_key_events', {
    key_id: id, event_type: 'issued', actor_id: actor, note: 'Activation key issued',
    metadata: { product_key: product!.key, plan_key: planKeyOf, valid_days: validDays },
  });
  // the full code never goes into the audit trail, only its last four characters
  audit(tx, {
    actor, org: orgId, action: 'ACTIVATION_KEY_ISSUED', resourceType: 'activation_key', resourceId: id, resourceName: masked(last4),
    details: {
      product_key: product!.key, plan_key: planKeyOf, valid_days: validDays, valid_until: validUntil,
      user_limit: plan?.user_limit ?? null, is_sandbox: isSandbox, bound_org_id: orgId,
    },
  });
  await tx.run();
  const row = (await one<Row>(a.db, 'SELECT * FROM activation_keys WHERE id = ?', [id], 'activation_keys'))!;
  // shown to the operator this once; only its hash is kept
  return { ...row, key_code: code };
};

const revokeActivationKey: RpcHandler = async (a, args) => {
  const actor = await requirePlatformPermission(a, 'platform:manage_activation');
  const reason = pgTrim(text(args, 'p_reason') ?? '');
  const keyId = uuidArg(args, 'p_key_id');
  if (keyId == null) fail('An activation key id is required');
  const key = await one<Row>(a.db, 'SELECT * FROM activation_keys WHERE id = ?', [keyId]);
  if (!key) fail(`Unknown activation key: ${keyId}`);
  const ALREADY = 'That activation key is already revoked';
  const NEEDS_REASON = 'A reason is required to revoke an activation key that has already been redeemed';
  if (key!.status === 'revoked') fail(ALREADY);
  const previous = String(key!.status);
  // a redeemed key has already granted access, so revoking it must be explainable later
  if (previous === 'redeemed' && reason === '') fail(NEEDS_REASON);
  const now = nowOf(a);
  const meta = fromDb('activation_keys', { metadata: key!.metadata }).metadata as Row | null;
  const last4 = String(meta?.key_last4 ?? String(key!.key_code).slice(-4));

  const tx = new Tx(a.db, actor);
  // the same checks when the batch runs, in case the key changed since it was read
  tx.assert(ALREADY, "(SELECT status FROM activation_keys WHERE id = ?) <> 'revoked'", keyId);
  tx.assert(NEEDS_REASON, "NOT ((SELECT status FROM activation_keys WHERE id = ?) = 'redeemed' AND ? = '')", keyId, reason);
  tx.sql("UPDATE activation_keys SET status = 'revoked', revoked_at = ?, revoked_by = ?, revoke_reason = ? WHERE id = ?", now, actor, reason || null, keyId);
  tx.insert('activation_key_events', {
    key_id: keyId, event_type: 'revoked', actor_id: actor, note: reason || 'Activation key revoked', metadata: { previous_status: previous },
  });
  audit(tx, {
    actor, org: (key!.org_id as string) ?? null, action: 'ACTIVATION_KEY_REVOKED', resourceType: 'activation_key', resourceId: keyId,
    resourceName: masked(last4), changes: { previous_status: previous, new_status: 'revoked' },
    details: { reason: reason || null, revoked_at: now, is_sandbox: Boolean(asBool(key!.is_sandbox)) },
  });
  await tx.run();
  return one(a.db, 'SELECT * FROM activation_keys WHERE id = ?', [keyId], 'activation_keys');
};

const listActivationKeys: RpcHandler = async (a, args) => {
  await requirePlatformPermission(a, 'platform:manage_activation');
  const limit = Math.min(Math.max(int(args, 'p_limit', 50) ?? 50, 1), 500);
  const pk = text(args, 'p_product_key');
  const st = text(args, 'p_status');
  const productKey = pk == null || pgTrim(pk) === '' ? null : pgTrim(pk);
  const status = st == null || pgTrim(st) === '' ? null : pgTrim(st);
  const rows = await all<Row>(a.db, `SELECT ak.id, '••••-••••-' || ${LAST4_SQL} AS key_code_masked, pp.key AS product_key, pp.name AS product_name,
      pl.name AS plan_name, ak.org_id, o.name AS org_name, ak.status, ak.valid_from, ak.valid_until, ak.user_limit, ak.redeemed_at,
      ak.is_sandbox, ak.created_at
    FROM activation_keys ak
    JOIN platform_products pp ON pp.id = ak.product_id
    LEFT JOIN product_plans pl ON pl.id = ak.plan_id
    LEFT JOIN organizations o ON o.id = ak.org_id
    WHERE (? IS NULL OR pp.key = ?) AND (? IS NULL OR ak.status = ?)
    ORDER BY ak.created_at DESC, ak.rowid DESC LIMIT ?`, [productKey, productKey, status, status, limit]);
  return rows.map((r) => ({ ...r, is_sandbox: Boolean(asBool(r.is_sandbox)) }));
};

// ---------- sandbox businesses ----------

const createSandboxBusiness: RpcHandler = async (a, args) => {
  const actor = needUser(a);
  if (!(await developerMode(a))) fail('Developer mode not granted');
  const rawName = text(args, 'p_name');
  if (rawName == null || pgTrim(rawName) === '') fail('A sandbox business name is required');
  const billingEmail = pgTrim(text(args, 'p_owner_email') ?? '') || null;

  // an obvious test marker: a sandbox must never be mistaken for a customer
  let name = pgTrim(rawName!);
  if (!name.startsWith('[SANDBOX] ')) name = `[SANDBOX] ${name}`;
  let base = name.replace(/[^a-zA-Z0-9]+/g, '-').toLowerCase().replace(/^-+|-+$/g, '');
  if (base === '') base = 'sandbox';
  const left40 = (s: string) => [...s].slice(0, 40).join('');
  let slug = `${left40(base)}-${randomHex(8)}`;
  while (await one(a.db, 'SELECT 1 AS ok FROM organizations WHERE slug = ?', [slug])) slug = `${left40(slug)}-${randomHex(8)}`;

  const product = await one<Row>(a.db, "SELECT id, key FROM platform_products WHERE key = 'trackoja'");
  if (!product) fail('The TrackOja product is not configured; a sandbox entitlement cannot be created');
  const plan = await one<Row>(a.db, "SELECT * FROM product_plans WHERE product_id = ? AND status = 'active' ORDER BY is_default DESC, sort_order ASC LIMIT 1", [product!.id]);

  // assert_sandbox_override: an entitlement with no verified payment may only land on a sandbox
  const setting = await one<{ value: string }>(a.db, "SELECT value FROM platform_settings WHERE key = 'developer.sandbox_required'");
  if (setting) {
    let value: unknown = setting.value;
    try { value = JSON.parse(setting.value); } catch { /* left as text */ }
    if (value !== true) fail('Developer overrides are disabled: the platform setting developer.sandbox_required is not true');
  }
  await guardWrite(a);

  const orgId = uuid();
  const now = nowOf(a);
  const planKey = (plan?.key as string | undefined) ?? null;
  const tx = new Tx(a.db, actor);
  // the caller owns what they create; the team triggers add the subscription and entitlement rows
  tx.insert('organizations', {
    id: orgId, name, slug, owner_id: actor, billing_email: billingEmail, billing_status: 'trial', trial_ends_at: null, is_sandbox: true,
  });
  tx.sql(`INSERT INTO organization_products (org_id, product_id, plan_id, status, source, agreed_monthly_price, agreed_user_limit, currency,
      activated_at, expires_at, is_sandbox, metadata)
    VALUES (?, ?, ?, 'active', 'manual', 0, ?, ?, ?, NULL, 1, json_object('product_key', ?, 'plan_key', ?, 'sandbox', json('true')))
    ON CONFLICT (org_id, product_id) DO UPDATE SET
      plan_id = excluded.plan_id, status = 'active', source = 'manual', agreed_monthly_price = excluded.agreed_monthly_price,
      agreed_user_limit = excluded.agreed_user_limit, currency = excluded.currency,
      activated_at = COALESCE(organization_products.activated_at, excluded.activated_at), expires_at = NULL, is_sandbox = 1,
      metadata = json_set(organization_products.metadata, '$.product_key', ?, '$.plan_key', ?, '$.sandbox', json('true')),
      updated_at = ?`,
  orgId, product!.id, plan?.id ?? null, plan?.user_limit ?? null, plan?.currency ?? 'NGN', now, product!.key, planKey, product!.key, planKey, now);
  audit(tx, {
    actor, org: orgId, action: 'SANDBOX_BUSINESS_CREATED', resourceType: 'organization', resourceId: orgId, resourceName: name,
    details: {
      is_sandbox: true, slug, billing_status: 'trial', entitlement_product_key: product!.key, entitlement_plan_key: planKey,
      created_through: 'developer_mode',
    },
  });
  await tx.run();
  return one(a.db, 'SELECT * FROM organizations WHERE id = ?', [orgId], 'organizations');
};

const listSandboxBusinesses: RpcHandler = async (a) => {
  if (!(await developerMode(a))) fail('Developer mode not granted');
  return all<Row>(a.db, `SELECT o.id AS org_id, o.name, o.slug, u.email AS owner_email, o.created_at
    FROM organizations o LEFT JOIN users u ON u.id = o.owner_id WHERE o.is_sandbox = 1 ORDER BY o.created_at DESC`);
};

export const activationRpcs: Record<string, RpcHandler> = {
  issue_activation_key: issueActivationKey,
  revoke_activation_key: revokeActivationKey,
  list_activation_keys: listActivationKeys,
  create_sandbox_business: createSandboxBusiness,
  list_sandbox_businesses: listSandboxBusinesses,
};
