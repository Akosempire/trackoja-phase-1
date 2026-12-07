// Developer mode (grants and sessions) and read-only support sessions
// (impersonation). Rewritten from get_my_developer_status, grant_developer_mode,
// revoke_developer_mode, list_developer_grants, start/end_developer_session,
// start/end_impersonation, get_active_impersonation and get_developer_diagnostics.
import type { RpcHandler } from '../../data/rpc';
import { Tx, all, num, one, uuid, type Args, type Row } from '../kit';
import {
  asBool, audit, clockMs, fail, maskEmail, myDeveloperMode, needUser, nowOf, pgLength, pgTrim,
  requirePlatformPermission, requireSuperAdmin, text,
} from './common';

const DAY = 86_400_000;

export const developerRpcs: Record<string, RpcHandler> = {
  async get_my_developer_status(a) {
    const uid = needUser(a);
    const grant = await one<Row>(a.db, "SELECT granted_at, expires_at FROM developer_access_grants WHERE user_id = ? AND status = 'active' ORDER BY granted_at DESC LIMIT 1", [uid]);
    const session = await one<Row>(a.db, "SELECT id FROM developer_sessions WHERE user_id = ? AND status = 'active' ORDER BY started_at DESC LIMIT 1", [uid]);
    return [{
      is_platform_admin: await a.isPlatformAdmin(),
      is_super_admin: await a.isPlatformSuperAdmin(),
      developer_mode: await myDeveloperMode(a),
      granted_at: grant?.granted_at ?? null,
      expires_at: grant?.expires_at ?? null,
      active_session_id: session?.id ?? null,
    }];
  },

  async grant_developer_mode(a, args: Args) {
    needUser(a);
    const actor = await requireSuperAdmin(a);
    const userId = text(args, 'p_user_id');
    if (userId == null) fail('Target user is required');
    const reasonRaw = text(args, 'p_reason');
    if (reasonRaw == null || pgLength(pgTrim(reasonRaw)) < 10) fail('A reason of at least 10 characters is required to grant developer mode');
    const reason = pgTrim(reasonRaw!);
    const days = Math.trunc(num(args, 'p_valid_days') ?? 30);
    if (days < 1 || days > 3650) fail('Developer mode validity must be between 1 and 3650 days');
    // never handed to an ordinary business user: the target must already be an active platform admin
    const admin = await one<Row>(a.db, "SELECT * FROM platform_admins WHERE user_id = ? AND status = 'active' LIMIT 1", [userId]);
    if (!admin) fail(`Developer mode may only be granted to an existing active platform admin (user ${userId})`);

    const now = nowOf(a);
    const expires = new Date(clockMs(a) + days * DAY).toISOString();
    const id = uuid();
    const tx = new Tx(a.db, actor);
    // at most one active grant per user: the new one replaces whatever was there
    tx.sql("UPDATE developer_access_grants SET status = 'revoked', revoked_at = ?, revoked_by = ?, reason = ? WHERE user_id = ? AND status = 'active'",
      now, actor, `Superseded by a new grant: ${reason}`, userId);
    tx.sql("INSERT INTO developer_access_grants (id, user_id, status, granted_by, granted_at, expires_at, reason) VALUES (?, ?, 'active', ?, ?, ?, ?)", id, userId, actor, now, expires, reason);
    // the grant only works while developer:access is held as well
    tx.sql("INSERT OR IGNORE INTO platform_admin_permissions (user_id, permission_key, granted_by) VALUES (?, 'developer:access', ?)", userId, actor);
    // platform-scoped event: org_id stays empty on purpose
    audit(tx, {
      actor, action: 'DEVELOPER_MODE_GRANTED', resourceType: 'user', resourceId: userId,
      details: { grant_id: id, reason, valid_days: days, expires_at: expires, target_admin_level: admin!.level, sandbox_only_overrides: true },
    });
    await tx.run();
    return one<Row>(a.db, 'SELECT * FROM developer_access_grants WHERE id = ?', [id], 'developer_access_grants');
  },

  async revoke_developer_mode(a, args: Args) {
    needUser(a);
    const actor = await requireSuperAdmin(a);
    const userId = text(args, 'p_user_id');
    if (userId == null) fail('Target user is required');
    const reasonRaw = text(args, 'p_reason');
    if (reasonRaw == null || pgTrim(reasonRaw) === '') fail('A reason is required to revoke developer mode');
    const reason = pgTrim(reasonRaw!);
    const noGrant = `No active developer grant for user ${userId}`;
    const grant = await one<Row>(a.db, "SELECT * FROM developer_access_grants WHERE user_id = ? AND status = 'active'", [userId]);
    if (!grant) fail(noGrant);

    const now = nowOf(a);
    const tx = new Tx(a.db, actor);
    tx.sql("UPDATE developer_access_grants SET status = 'revoked', revoked_at = ?, revoked_by = ?, reason = ? WHERE id = ? AND status = 'active'", now, actor, reason, grant!.id);
    tx.assertChanged(noGrant);
    // a revoked grant must not leave an open session behind
    tx.sql("UPDATE developer_sessions SET status = 'ended', ended_at = ?, last_seen_at = ? WHERE user_id = ? AND status = 'active'", now, now, userId);
    tx.sql("DELETE FROM platform_admin_permissions WHERE user_id = ? AND permission_key = 'developer:access'", userId);
    audit(tx, {
      actor, action: 'DEVELOPER_MODE_REVOKED', resourceType: 'user', resourceId: userId,
      details: { grant_id: grant!.id, reason, revoked_at: now, expires_at: grant!.expires_at ?? null, sessions_ended: true },
    });
    await tx.run();
    return one<Row>(a.db, 'SELECT * FROM developer_access_grants WHERE id = ?', [grant!.id], 'developer_access_grants');
  },

  async list_developer_grants(a) {
    await requireSuperAdmin(a);
    return all<Row>(a.db, `SELECT g.user_id, u.email, g.status, pa.level, gb.email AS granted_by_email, g.granted_at, g.expires_at, g.revoked_at, g.reason
      FROM developer_access_grants g
      LEFT JOIN users u ON u.id = g.user_id
      LEFT JOIN platform_admins pa ON pa.user_id = g.user_id
      LEFT JOIN users gb ON gb.id = g.granted_by
      ORDER BY g.granted_at DESC`);
  },

  async start_developer_session(a) {
    const uid = needUser(a);
    if (!(await myDeveloperMode(a))) fail('Developer mode not granted');
    const now = nowOf(a);
    const id = uuid();
    const tx = new Tx(a.db, uid);
    // one open developer session per user
    tx.sql("UPDATE developer_sessions SET status = 'ended', ended_at = ?, last_seen_at = ? WHERE user_id = ? AND status = 'active'", now, now, uid);
    tx.insert('developer_sessions', { id, user_id: uid, status: 'active', started_at: now, last_seen_at: now, metadata: { opened_by: 'start_developer_session', overrides: 'sandbox_only' } });
    await tx.run();
    return one<Row>(a.db, 'SELECT * FROM developer_sessions WHERE id = ?', [id], 'developer_sessions');
  },

  async end_developer_session(a) {
    const uid = needUser(a);
    const now = nowOf(a);
    await new Tx(a.db, uid).sql("UPDATE developer_sessions SET status = 'ended', ended_at = ?, last_seen_at = ? WHERE user_id = ? AND status = 'active'", now, now, uid).run();
    return null;
  },

  async start_impersonation(a, args: Args) {
    const actor = await requirePlatformPermission(a, 'platform:impersonate');
    const reasonRaw = text(args, 'p_reason');
    if (reasonRaw == null || pgLength(pgTrim(reasonRaw)) < 10) fail('A reason of at least 10 characters is required to start impersonation');
    const reason = pgTrim(reasonRaw!);
    const minutes = Math.min(Math.max(Math.trunc(num(args, 'p_minutes') ?? 15), 1), 60);
    const orgId = text(args, 'p_org_id');
    if (orgId == null) fail('Organization is required');
    const org = await one<Row>(a.db, 'SELECT * FROM organizations WHERE id = ?', [orgId], 'organizations');
    if (!org) fail(`Organization not found: ${orgId}`);
    // one live support session at a time
    const busy = 'You already have an active impersonation session; end it first';
    if (await one(a.db, "SELECT 1 AS ok FROM impersonation_sessions WHERE admin_user_id = ? AND status = 'active'", [actor])) fail(busy);
    // a sandbox business is reached through developer mode, not by impersonating
    if (org!.is_sandbox === true && !(await myDeveloperMode(a))) fail('Sandbox businesses are reached through developer mode, not impersonation');

    const now = nowOf(a);
    const expires = new Date(clockMs(a) + minutes * 60_000).toISOString();
    const id = uuid();
    const tx = new Tx(a.db, actor);
    tx.assert(busy, "NOT EXISTS (SELECT 1 FROM impersonation_sessions WHERE admin_user_id = ? AND status = 'active')", actor);
    tx.sql(`INSERT INTO impersonation_sessions (id, admin_user_id, target_org_id, target_user_id, mode, reason, status, started_at, expires_at)
      VALUES (?, ?, ?, ?, 'read_only', ?, 'active', ?, ?)`, id, actor, orgId, org!.owner_id, reason, now, expires);
    audit(tx, {
      actor, org: orgId, action: 'IMPERSONATION_STARTED', resourceType: 'organization', resourceId: orgId, resourceName: org!.name as string,
      details: { session_id: id, reason, minutes, mode: 'read_only', expires_at: expires },
    });
    await tx.run();
    return one<Row>(a.db, 'SELECT * FROM impersonation_sessions WHERE id = ?', [id], 'impersonation_sessions');
  },

  async end_impersonation(a, args: Args) {
    const actor = needUser(a);
    const sessionId = text(args, 'p_session_id');
    let session: Row | null;
    if (sessionId == null) {
      // the caller's own live session
      session = await one<Row>(a.db, "SELECT * FROM impersonation_sessions WHERE admin_user_id = ? AND status = 'active' ORDER BY started_at DESC LIMIT 1", [actor]);
    } else {
      // their own session, or any session when the caller is a platform admin
      session = await one<Row>(a.db, 'SELECT * FROM impersonation_sessions WHERE id = ? LIMIT 1', [sessionId]);
      if (session && session.admin_user_id !== actor && !(await a.isPlatformAdmin())) session = null;
    }
    if (!session) fail('No impersonation session found to end');
    if (session!.status !== 'active') fail(`Impersonation session ${session!.id} is not active`);

    const now = nowOf(a);
    const endedReason = 'Ended by the impersonating admin';
    const tx = new Tx(a.db, actor);
    tx.sql("UPDATE impersonation_sessions SET status = 'ended', ended_at = ?, ended_reason = ? WHERE id = ? AND status = 'active'", now, endedReason, session!.id);
    tx.assertChanged(`Impersonation session ${session!.id} is not active`);
    audit(tx, {
      actor, org: session!.target_org_id as string, action: 'IMPERSONATION_ENDED', resourceType: 'organization', resourceId: session!.target_org_id as string,
      resourceName: endedReason, details: { session_id: session!.id, started_at: session!.started_at, ended_at: now, mode: session!.mode },
    });
    await tx.run();
    return one<Row>(a.db, 'SELECT * FROM impersonation_sessions WHERE id = ?', [session!.id], 'impersonation_sessions');
  },

  async get_active_impersonation(a) {
    const uid = needUser(a);
    const nowMs = clockMs(a);
    const rows = await all<Row>(a.db, `SELECT s.id AS session_id, s.target_org_id AS org_id, o.name AS org_name, s.expires_at, s.reason
      FROM impersonation_sessions s JOIN organizations o ON o.id = s.target_org_id
      WHERE s.admin_user_id = ? AND s.status = 'active' AND s.expires_at > ?
      ORDER BY s.started_at DESC LIMIT 1`, [uid, new Date(nowMs).toISOString()]);
    return rows.map((r) => ({
      session_id: r.session_id, org_id: r.org_id, org_name: r.org_name, expires_at: r.expires_at,
      seconds_remaining: Math.max(0, Math.floor((Date.parse(String(r.expires_at)) - nowMs) / 1000)),
      reason: r.reason,
    }));
  },

  async get_developer_diagnostics(a, args: Args) {
    needUser(a);
    if (!(await myDeveloperMode(a))) fail('Developer mode not granted');
    const orgId = text(args, 'p_org_id');
    if (orgId == null) fail('Organization is required');
    const org = await one<Row>(a.db, 'SELECT * FROM organizations WHERE id = ?', [orgId], 'organizations');
    if (!org) fail(`Organization not found: ${orgId}`);

    // emails leave masked, never whole
    const ownerEmail = (await one<{ email: string }>(a.db, 'SELECT email FROM users WHERE id = ?', [org!.owner_id]))?.email ?? null;

    const entitlements = (await all<Row>(a.db, `SELECT pp.key AS product_key, pp.name AS product_name, pl.key AS plan_key, pl.name AS plan_name,
        op.status, op.agreed_user_limit, op.expires_at, op.is_sandbox
      FROM organization_products op JOIN platform_products pp ON pp.id = op.product_id LEFT JOIN product_plans pl ON pl.id = op.plan_id
      WHERE op.org_id = ? ORDER BY pp.key`, [orgId])).map((r) => ({ ...r, is_sandbox: asBool(r.is_sandbox) }));

    const sub = await one<Row>(a.db, `SELECT s.status, sp.name AS plan_name, s.current_period_end, s.trial_end
      FROM subscriptions s LEFT JOIN subscription_plans sp ON sp.id = s.plan_id WHERE s.org_id = ? LIMIT 1`, [orgId]);

    // status counts only: provider payloads and references are never read
    const pay = await one<Row>(a.db, `SELECT
        COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0) AS pending,
        COALESCE(SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END), 0) AS success,
        COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed
      FROM subscription_transactions WHERE org_id = ?`, [orgId]);

    const flags = (await all<Row>(a.db, "SELECT key, description, enabled, scope, is_sandbox FROM feature_flags WHERE scope = 'platform' OR org_id = ? ORDER BY key", [orgId]))
      .map((f) => ({ key: f.key, description: f.description ?? null, enabled: asBool(f.enabled), scope: f.scope, is_sandbox: asBool(f.is_sandbox) }));

    // the last ten failed or attempted audit rows; changes and details are left out
    const errors = (await all<Row>(a.db, `SELECT a.action, a.resource_type, a.resource_name, a.status, a.created_at, au.email
      FROM audit_logs a LEFT JOIN users au ON au.id = a.actor_id
      WHERE a.org_id = ? AND a.status IN ('failed', 'attempted') ORDER BY a.created_at DESC LIMIT 10`, [orgId]))
      .map((e) => ({ action: e.action, resource_type: e.resource_type, resource_name: e.resource_name ?? null, status: e.status, created_at: e.created_at, actor_email: maskEmail(e.email as string | null) }));

    return {
      redacted: true,
      generated_at: nowOf(a),
      org: {
        id: org!.id, name: org!.name, slug: org!.slug, is_sandbox: org!.is_sandbox, billing_status: org!.billing_status ?? null,
        created_at: org!.created_at ?? null, owner_email: maskEmail(ownerEmail),
      },
      override_policy: {
        sandbox_only: true,
        override_allowed: org!.is_sandbox === true,
        act_as_customer: false,
        note: 'Diagnostics are read-only. Overrides are permitted only on sandbox organizations and this payload contains nothing that would let a caller act as the customer.',
      },
      entitlements,
      subscription: { status: sub?.status ?? null, plan_name: sub?.plan_name ?? null, current_period_end: sub?.current_period_end ?? null, trial_end: sub?.trial_end ?? null },
      payment_events: { pending: Number(pay?.pending ?? 0), success: Number(pay?.success ?? 0), failed: Number(pay?.failed ?? 0) },
      feature_flags: flags,
      recent_errors: errors,
      excluded: ['secret_keys', 'api_tokens', 'passwords', 'payment_provider_payloads', 'webhook_signatures', 'raw_metadata', 'transaction_references'],
    };
  },
};
