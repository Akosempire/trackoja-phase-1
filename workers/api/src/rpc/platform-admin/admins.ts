// Platform admin accounts: who runs the TrackOja dashboard, at what level, with
// which permissions. Rewritten from get_my_platform_permissions,
// list_platform_admin_accounts(_v2), grant_platform_admin, revoke_platform_admin,
// set_platform_admin_level and set_platform_admin_permission.
import type { RpcHandler } from '../../data/rpc';
import { Access, Tx, all, one, type Args, type Row } from '../kit';
import {
  audit, explicitPermissions, fail, fullName, levelBaseline, loadPlatformMaps, myDeveloperMode, needUser,
  nowOf, pgLength, pgTrim, requirePlatformPermission, requireSuperAdmin, text,
} from './common';

const adminRow = async (a: Access, userId: string) => one<Row>(a.db, 'SELECT * FROM platform_admins WHERE user_id = ?', [userId], 'platform_admins');

/** Replace a user's permission rows with a level's baseline */
function seedBaseline(tx: Tx, userId: string, baseline: string[], actor: string) {
  tx.sql('DELETE FROM platform_admin_permissions WHERE user_id = ?', userId);
  for (const key of baseline) tx.sql('INSERT OR IGNORE INTO platform_admin_permissions (user_id, permission_key, granted_by) VALUES (?, ?, ?)', userId, key, actor);
}

const ONLY_OWNER = "(SELECT count(*) FROM platform_admins WHERE level = 'super_admin' AND status = 'active') > 1";

export const adminRpcs: Record<string, RpcHandler> = {
  async get_my_platform_permissions(a) {
    const uid = needUser(a);
    const maps = await loadPlatformMaps(a, [uid]);
    return [{
      is_platform_admin: await a.isPlatformAdmin(),
      is_super_admin: await a.isPlatformSuperAdmin(),
      developer_mode: await myDeveloperMode(a),
      permissions: maps.permissions(uid),
    }];
  },

  async list_platform_admin_accounts(a) {
    await requirePlatformPermission(a, 'platform:manage_users');
    const rows = await all<Row>(a.db, `SELECT pa.user_id, u.email, pa.level, pa.status, pa.granted_at
      FROM platform_admins pa JOIN users u ON u.id = pa.user_id ORDER BY pa.level, u.email`);
    const maps = await loadPlatformMaps(a, rows.map((r) => String(r.user_id)));
    const out: Row[] = [];
    for (const r of rows) {
      out.push({
        user_id: r.user_id, email: r.email, level: r.level, status: r.status,
        permissions: await explicitPermissions(a, String(r.user_id)),
        developer_mode: maps.developerMode(String(r.user_id)),
        granted_at: r.granted_at,
      });
    }
    return out;
  },

  async list_platform_admin_accounts_v2(a) {
    await requirePlatformPermission(a, 'platform:manage_users');
    // owners first, then the active accounts, then by email
    const rows = await all<Row>(a.db, `SELECT pa.user_id, u.email, u.first_name, u.last_name, pa.level, pa.status, pa.granted_at, pa.revoked_at, pa.note,
        (SELECT g.email FROM users g WHERE g.id = pa.granted_by) AS granted_by_email
      FROM platform_admins pa JOIN users u ON u.id = pa.user_id
      ORDER BY (pa.level = 'super_admin' AND pa.status = 'active') DESC, (pa.status = 'active') DESC, u.email`);
    const maps = await loadPlatformMaps(a, rows.map((r) => String(r.user_id)));
    return rows.map((r) => {
      const perms = maps.permissions(String(r.user_id));
      return {
        user_id: r.user_id, email: r.email, full_name: fullName(r.first_name, r.last_name), level: r.level, status: r.status,
        permissions: perms, permission_count: perms.length, developer_mode: maps.developerMode(String(r.user_id)),
        granted_by_email: r.granted_by_email ?? null, granted_at: r.granted_at, revoked_at: r.revoked_at ?? null, note: r.note ?? null,
      };
    });
  },

  async grant_platform_admin(a, args: Args) {
    const actor = await requireSuperAdmin(a);
    const userId = text(args, 'p_user_id');
    if (userId == null) fail('Target user is required');
    const level = text(args, 'p_level');
    const baseline = levelBaseline(level);
    if (baseline == null) fail(`Invalid platform level: ${level ?? '(none)'}`);
    const note = text(args, 'p_note');
    const user = await one<{ email: string | null }>(a.db, 'SELECT email FROM users WHERE id = ?', [userId]);
    if (user?.email == null) fail(`Unknown user: ${userId}`);
    const existing = await adminRow(a, userId!);
    const already = 'That user is already an active platform admin; change their level instead';
    if (existing && existing.status === 'active') fail(already);

    const now = nowOf(a);
    const tx = new Tx(a.db, actor);
    if (existing) {
      // user_id is unique, so the old row comes back to life instead of a second one
      tx.sql(`UPDATE platform_admins SET level = ?, status = 'active', note = COALESCE(?, note), granted_by = ?, granted_at = ?, revoked_at = NULL, updated_at = ?
        WHERE id = ? AND status <> 'active'`, level, note, actor, now, now, existing.id);
    } else {
      tx.sql("INSERT OR IGNORE INTO platform_admins (user_id, level, status, note, granted_by, granted_at) VALUES (?, ?, 'active', ?, ?, ?)", userId, level, note, actor, now);
    }
    tx.assertChanged(already);
    // a super admin holds everything implicitly, so it gets no rows
    seedBaseline(tx, userId!, baseline!, actor);
    // the older flags stay in step
    tx.sql('UPDATE users SET is_platform_admin = 1, is_platform_super_admin = ?, updated_at = ? WHERE id = ?', level === 'super_admin' ? 1 : 0, now, userId);
    audit(tx, {
      actor, action: 'PLATFORM_ADMIN_GRANTED', resourceType: 'platform_admin', resourceId: userId, resourceName: user!.email,
      changes: { previous: null, new: { level } }, details: { note, baseline_permissions: baseline },
    });
    await tx.run();
    return adminRow(a, userId!);
  },

  async revoke_platform_admin(a, args: Args) {
    const actor = await requireSuperAdmin(a);
    const userId = text(args, 'p_user_id');
    if (userId == null) fail('Target user is required');
    const reason = text(args, 'p_reason');
    if (reason == null || pgLength(pgTrim(reason)) < 5) fail('A reason is required to revoke platform access');
    if (userId === actor) fail('You cannot revoke your own platform access');
    const existing = await one<Row>(a.db, "SELECT * FROM platform_admins WHERE user_id = ? AND status = 'active'", [userId]);
    if (!existing) fail('Target user is not a platform admin');
    const ownerMsg = 'This is the only platform owner; promote another account before revoking it';
    if (existing!.level === 'super_admin') {
      const n = await one<{ n: number }>(a.db, "SELECT count(*) AS n FROM platform_admins WHERE level = 'super_admin' AND status = 'active'");
      if (Number(n?.n ?? 0) <= 1) fail(ownerMsg);
    }
    const email = (await one<{ email: string }>(a.db, 'SELECT email FROM users WHERE id = ?', [userId]))?.email ?? null;

    const now = nowOf(a);
    const tx = new Tx(a.db, actor);
    // checked again at write time: two owners revoking each other can't both win
    if (existing!.level === 'super_admin') tx.assert(ownerMsg, ONLY_OWNER);
    tx.sql("UPDATE platform_admins SET status = 'revoked', revoked_at = ?, updated_at = ? WHERE id = ? AND status = 'active'", now, now, existing!.id);
    tx.assertChanged('Target user is not a platform admin');
    tx.sql('DELETE FROM platform_admin_permissions WHERE user_id = ?', userId);
    // developer mode means nothing without platform access, so it goes too
    tx.sql("UPDATE developer_access_grants SET status = 'revoked', revoked_at = ?, revoked_by = ?, updated_at = ? WHERE user_id = ? AND status = 'active'", now, actor, now, userId);
    tx.sql("UPDATE developer_sessions SET status = 'ended', ended_at = ? WHERE user_id = ? AND status = 'active'", now, userId);
    tx.sql('UPDATE users SET is_platform_admin = 0, is_platform_super_admin = 0, updated_at = ? WHERE id = ?', now, userId);
    audit(tx, {
      actor, action: 'PLATFORM_ADMIN_REVOKED', resourceType: 'platform_admin', resourceId: userId, resourceName: email,
      changes: { previous: { level: existing!.level, status: 'active' }, new: { level: existing!.level, status: 'revoked' } },
      details: { reason: pgTrim(reason!), developer_access_revoked: true },
    });
    await tx.run();
    return adminRow(a, userId!);
  },

  async set_platform_admin_level(a, args: Args) {
    const actor = await requireSuperAdmin(a);
    const userId = text(args, 'p_user_id');
    if (userId == null) fail('Target user is required');
    const level = text(args, 'p_level');
    const baseline = levelBaseline(level);
    if (baseline == null) fail(`Invalid platform level: ${level ?? '(none)'}`);
    const note = text(args, 'p_note');
    const existing = await one<Row>(a.db, "SELECT * FROM platform_admins WHERE user_id = ? AND status = 'active'", [userId]);
    if (!existing) fail('Target user is not a platform admin');
    // the platform must always have an owner, or nobody can manage it again
    const demotesOwner = existing!.level === 'super_admin' && level !== 'super_admin';
    const ownerMsg = 'This is the only platform owner; promote another account before changing this one';
    if (demotesOwner) {
      const n = await one<{ n: number }>(a.db, "SELECT count(*) AS n FROM platform_admins WHERE level = 'super_admin' AND status = 'active'");
      if (Number(n?.n ?? 0) <= 1) fail(ownerMsg);
    }
    const email = (await one<{ email: string }>(a.db, 'SELECT email FROM users WHERE id = ?', [userId]))?.email ?? null;

    const now = nowOf(a);
    const tx = new Tx(a.db, actor);
    if (demotesOwner) tx.assert(ownerMsg, ONLY_OWNER);
    tx.sql("UPDATE platform_admins SET level = ?, note = COALESCE(?, note), updated_at = ? WHERE id = ? AND status = 'active'", level, note, now, existing!.id);
    tx.assertChanged('Target user is not a platform admin');
    // permissions follow the level
    seedBaseline(tx, userId!, baseline!, actor);
    tx.sql('UPDATE users SET is_platform_admin = 1, is_platform_super_admin = ?, updated_at = ? WHERE id = ?', level === 'super_admin' ? 1 : 0, now, userId);
    audit(tx, {
      actor, action: 'PLATFORM_ADMIN_LEVEL_CHANGED', resourceType: 'platform_admin', resourceId: userId, resourceName: email,
      changes: { previous: { level: existing!.level }, new: { level } }, details: { note, baseline_permissions: baseline },
    });
    await tx.run();
    return adminRow(a, userId!);
  },

  async set_platform_admin_permission(a, args: Args) {
    const actor = await requirePlatformPermission(a, 'platform:manage_users');
    // only a super admin may hand out platform permissions
    if (!(await a.isPlatformSuperAdmin())) fail('Permission denied: platform super admin required');
    const userId = text(args, 'p_user_id');
    const key = text(args, 'p_permission_key');
    const raw = args.p_granted;
    const granted = raw == null ? null : raw === true || raw === 'true' || raw === 1;
    if (userId === actor && granted === false && key === 'platform:manage_users') fail('You cannot remove your own ability to manage platform users');
    const target = await one<{ level: string }>(a.db, 'SELECT level FROM platform_admins WHERE user_id = ?', [userId]);
    if (target?.level == null) fail('Target user is not a platform admin');
    if (target!.level === 'super_admin') fail('Super admins hold every permission and cannot be edited individually');
    if (!(await one(a.db, 'SELECT 1 AS ok FROM platform_permissions WHERE key = ?', [key]))) fail(`Unknown permission: ${key ?? '<NULL>'}`);

    const tx = new Tx(a.db, actor);
    // Postgres: IF p_granted ... ELSE, so a missing value removes the permission
    if (granted) tx.sql('INSERT OR IGNORE INTO platform_admin_permissions (user_id, permission_key, granted_by) VALUES (?, ?, ?)', userId, key, actor);
    else tx.sql('DELETE FROM platform_admin_permissions WHERE user_id = ? AND permission_key = ?', userId, key);
    audit(tx, {
      actor, action: granted ? 'PLATFORM_PERMISSION_GRANTED' : 'PLATFORM_PERMISSION_REVOKED', resourceType: 'platform_admin', resourceId: userId,
      details: { permission: key },
    });
    await tx.run();
    return { user_id: userId, permission: key, granted };
  },
};
