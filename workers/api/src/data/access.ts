// Who may see and do what: the TypeScript form of the Postgres helpers the row
// security policies used (get_user_active_store_ids, user_has_permission,
// _acting_member, is_platform_admin, platform_user_has_permission...).
// One Access per request; answers are cached for that request only.
import type { D1Database } from '../db';

type Row = Record<string, unknown>;

export class Access {
  private cache = new Map<string, Promise<unknown>>();

  /** TrackOja's own server code (Postgres: the service role). Table rules don't apply. */
  system = false;

  /**
   * The caller's session was confirmed with an authenticator code ('aal2').
   * Platform admin rights only count when it was (platform_session_is_two_step).
   * Set from the access token for app requests; true for internal checks.
   */
  twoStep = true;

  constructor(readonly db: D1Database, readonly userId: string | null, private readonly now: () => number = Date.now) {}

  /** Access for TrackOja's server functions: sees and changes every row, like the service role */
  static system(db: D1Database, now: () => number = Date.now): Access {
    const a = new Access(db, null, now);
    a.system = true;
    return a;
  }

  private memo<T>(key: string, load: () => Promise<T>): Promise<T> {
    if (!this.cache.has(key)) this.cache.set(key, load());
    return this.cache.get(key) as Promise<T>;
  }

  private nowIso() { return new Date(this.now()).toISOString(); }

  /** This request's clock (tests set it), in milliseconds */
  nowMs() { return this.now(); }

  /** Forget cached answers, after a write that changes membership or roles */
  reset() { this.cache.clear(); }

  /** get_billing_availability() */
  billing(): Promise<{ payment_system: string; trial_enabled: boolean; trial_days: number }> {
    return this.memo('billing', async () => {
      const { results } = await this.db.prepare("SELECT key, value FROM platform_settings WHERE key IN ('billing.payment_system', 'billing.trial_enabled', 'billing.default_trial_days')").all<{ key: string; value: string }>();
      const get = (k: string) => { const r = results.find((x) => x.key === k); if (!r) return undefined; try { return JSON.parse(r.value); } catch { return undefined; } };
      return {
        payment_system: typeof get('billing.payment_system') === 'string' ? get('billing.payment_system') : 'DISABLED',
        trial_enabled: get('billing.trial_enabled') === true,
        trial_days: Number.parseInt(String(get('billing.default_trial_days') ?? 0), 10) || 0,
      };
    });
  }

  /** Orgs whose TrackOja trial has ended without payment: their stores are locked */
  private lockedOrgIds(): Promise<Set<string>> {
    return this.memo('locked', async () => {
      const { results } = await this.db.prepare(`SELECT op.org_id, op.status, op.source, op.expires_at, op.trial_ends_at
        FROM organization_products op JOIN platform_products pp ON pp.id = op.product_id
        WHERE pp.key = 'trackoja' AND op.trial_started_at IS NOT NULL AND op.source = 'trial'`).all<Row>();
      const billing = await this.billing();
      const now = this.nowIso();
      const locked = new Set<string>();
      for (const op of results) {
        const access = (op.status === 'active' && (op.expires_at == null || String(op.expires_at) > now))
          || (op.status === 'trialing' && op.source === 'trial' && op.trial_ends_at != null && (String(op.trial_ends_at) > now || billing.payment_system !== 'LIVE'));
        if (!access) locked.add(String(op.org_id));
      }
      return locked;
    });
  }

  /** _acting_member: the cashier this shared till account is acting as in the store's business */
  actingMember(storeId: string, accountId = this.userId): Promise<string | null> {
    return this.memo(`acting:${accountId}:${storeId}`, async () => {
      if (!accountId) return null;
      const r = await this.db.prepare(`SELECT a.cashier_id FROM till_acting_cashiers a
        JOIN stores s1 ON s1.id = a.store_id JOIN stores s2 ON s2.id = ? AND s2.org_id = s1.org_id
        WHERE a.account_id = ? AND a.cashier_id <> ? ORDER BY a.set_at DESC LIMIT 1`).bind(storeId, accountId, accountId).first<{ cashier_id: string }>();
      return r?.cashier_id ?? null;
    });
  }

  /** effective_user_id: who is really acting in this store */
  async effectiveUserId(storeId: string): Promise<string | null> {
    return (await this.actingMember(storeId)) ?? this.userId;
  }

  /** get_user_active_store_ids */
  activeStoreIds(): Promise<string[]> {
    return this.memo('stores', async () => {
      if (!this.userId) return [];
      const { results } = await this.db.prepare(`SELECT sm.store_id, s.org_id FROM store_members sm JOIN stores s ON s.id = sm.store_id
        WHERE sm.user_id = ? AND sm.status = 'active'`).bind(this.userId).all<{ store_id: string; org_id: string }>();
      const locked = await this.lockedOrgIds();
      const out: string[] = [];
      for (const r of results) {
        if (locked.has(r.org_id)) continue;
        const acting = await this.actingMember(r.store_id);
        if (acting) {
          const ok = await this.db.prepare("SELECT 1 AS ok FROM store_members WHERE store_id = ? AND user_id = ? AND status = 'active'").bind(r.store_id, acting).first();
          if (!ok) continue;
        }
        out.push(r.store_id);
      }
      return out;
    });
  }

  /** Every permission name a member holds in a store (_member_has_permission) */
  private memberPermissions(memberId: string, storeId: string): Promise<Set<string>> {
    return this.memo(`perms:${memberId}:${storeId}`, async () => {
      const { results } = await this.db.prepare(`SELECT p.name FROM store_members sm JOIN role_permissions rp ON rp.role_id = sm.role_id
        JOIN permissions p ON p.id = rp.permission_id WHERE sm.user_id = ? AND sm.store_id = ? AND sm.status = 'active'`).bind(memberId, storeId).all<{ name: string }>();
      return new Set(results.map((r) => r.name));
    });
  }

  /** user_has_permission(auth.uid(), store, permission) */
  async can(storeId: string | null | undefined, permission: string): Promise<boolean> {
    if (!this.userId || !storeId) return false;
    const member = (await this.actingMember(storeId)) ?? this.userId;
    if (!(await this.memberPermissions(member, storeId)).has(permission)) return false;
    const org = await this.storeOrg(storeId);
    return !(org && (await this.lockedOrgIds()).has(org));
  }

  /** Active stores where the user holds a permission */
  async storesWhere(permission: string): Promise<string[]> {
    const out: string[] = [];
    for (const s of await this.activeStoreIds()) if (await this.can(s, permission)) out.push(s);
    return out;
  }

  storeOrg(storeId: string): Promise<string | null> {
    return this.memo(`org:${storeId}`, async () => (await this.db.prepare('SELECT org_id FROM stores WHERE id = ?').bind(storeId).first<{ org_id: string }>())?.org_id ?? null);
  }

  /** get_user_org_ids */
  orgIds(): Promise<string[]> {
    return this.memo('orgs', async () => {
      if (!this.userId) return [];
      const { results } = await this.db.prepare('SELECT org_id FROM organization_members WHERE user_id = ?').bind(this.userId).all<{ org_id: string }>();
      return results.map((r) => r.org_id);
    });
  }

  /** get_owned_org_ids */
  ownedOrgIds(): Promise<string[]> {
    return this.memo('owned', async () => {
      if (!this.userId) return [];
      const { results } = await this.db.prepare('SELECT id FROM organizations WHERE owner_id = ?').bind(this.userId).all<{ id: string }>();
      return results.map((r) => r.id);
    });
  }

  private platformRow(): Promise<{ legacy: boolean; superFlag: boolean; level: string | null; status: string | null }> {
    return this.memo('platform', async () => {
      // no admin rights from a password alone
      if (!this.userId || !this.twoStep) return { legacy: false, superFlag: false, level: null, status: null };
      const u = await this.db.prepare('SELECT is_platform_admin, is_platform_super_admin FROM users WHERE id = ?').bind(this.userId).first<{ is_platform_admin: number; is_platform_super_admin: number }>();
      const pa = await this.db.prepare('SELECT level, status FROM platform_admins WHERE user_id = ? LIMIT 1').bind(this.userId).first<{ level: string; status: string }>();
      return { legacy: Boolean(u?.is_platform_admin), superFlag: Boolean(u?.is_platform_super_admin), level: pa?.level ?? null, status: pa?.status ?? null };
    });
  }

  /** is_impersonating: a platform admin in a read-only support session */
  isImpersonating(): Promise<boolean> {
    return this.memo('impersonating', async () => {
      if (!this.userId) return false;
      return Boolean(await this.db.prepare("SELECT 1 AS ok FROM impersonation_sessions WHERE admin_user_id = ? AND status = 'active' AND expires_at > ?").bind(this.userId, this.nowIso()).first());
    });
  }

  /** is_platform_admin */
  async isPlatformAdmin(): Promise<boolean> {
    const p = await this.platformRow();
    return p.legacy || p.status === 'active';
  }

  /** is_platform_super_admin */
  async isPlatformSuperAdmin(): Promise<boolean> {
    const p = await this.platformRow();
    return (p.level === 'super_admin' && p.status === 'active') || p.superFlag;
  }

  /** platform_user_has_permission */
  async platformCan(permission: string): Promise<boolean> {
    if (!this.userId) return false;
    const p = await this.platformRow();
    if (p.status != null) {
      if (p.status !== 'active') return false;
      if (p.level === 'super_admin') return true;
      return this.memo(`pp:${permission}`, async () => Boolean(await this.db.prepare('SELECT 1 AS ok FROM platform_admin_permissions WHERE user_id = ? AND permission_key = ?').bind(this.userId, permission).first()));
    }
    if (await this.isPlatformAdmin()) return ['platform:view', 'platform:support', 'platform:manage_businesses'].includes(permission);
    return false;
  }
}
