// Named calls for the team area (businesses, stores, membership, onboarding,
// entry routing, business and account deletion, data export, time in the app),
// rewritten from the Postgres functions. See kit.ts.
// Triggers for these tables live in migrations/0110_team.sql.
import type { RpcHandler } from '../data/rpc';
import {
  Access, RpcError, Tx, all, fromDb, guardWrite, lagosDate, nowIso, one, str, num, uuid,
  requirePermission, type Row,
} from './kit';
import { appSite, mailer } from '../mail';
import { inviteEmail } from '../auth/brevo';

// ---------- shared helpers ----------

/** The request clock (tests can fix it); Access keeps it private */
function clockMs(a: Access): number {
  const fn = (a as unknown as { now?: () => number }).now;
  return typeof fn === 'function' ? fn() : Date.now();
}
const nowOf = (a: Access) => nowIso(clockMs(a));

function needUser(a: Access, message = 'Authentication required'): string {
  if (!a.userId) throw new RpcError(message, 401, 'P0001');
  return a.userId;
}

/** Postgres trim(): strips spaces only, not tabs or new lines */
const pgTrim = (v: string) => v.replace(/^ +| +$/g, '');

/** A product key argument: Postgres used the default only when the key was left out */
function productKeyArg(args: Record<string, unknown>): string | null {
  const v = args.p_product_key;
  return v === undefined ? 'trackoja' : v == null ? null : String(v);
}

/** Postgres: lower(name) with every run of other characters turned into one '-', trimmed of '-' */
function slugPart(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}
function randomHex(bytes: number): string {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

async function productId(a: Access, key: string | null): Promise<string | null> {
  if (key == null) return null;
  return (await one<{ id: string }>(a.db, 'SELECT id FROM platform_products WHERE key = ?', [key]))?.id ?? null;
}

/** product_entitlement_has_access(org, product) */
async function entitlementHasAccess(a: Access, orgId: string, product: string): Promise<boolean> {
  const op = await one<Row>(a.db, 'SELECT status, source, expires_at, trial_ends_at FROM organization_products WHERE org_id = ? AND product_id = ?', [orgId, product]);
  if (!op) return false;
  const now = nowOf(a);
  if (op.status === 'active' && (op.expires_at == null || String(op.expires_at) > now)) return true;
  if (op.status === 'trialing' && op.source === 'trial' && op.trial_ends_at != null) {
    return String(op.trial_ends_at) > now || (await a.billing()).payment_system !== 'LIVE';
  }
  return false;
}

/** is_business_owner(org): the owner (or an owner member), not while a cashier is acting on the account */
async function isBusinessOwner(a: Access, orgId: string): Promise<boolean> {
  if (!a.userId) return false;
  const owner = await one(a.db, `SELECT 1 AS ok WHERE EXISTS (SELECT 1 FROM organizations WHERE id = ? AND owner_id = ?)
    OR EXISTS (SELECT 1 FROM organization_members WHERE org_id = ? AND user_id = ? AND role = 'owner')`, [orgId, a.userId, orgId, a.userId]);
  if (!owner) return false;
  const acting = await one(a.db, `SELECT 1 AS ok FROM till_acting_cashiers t JOIN stores s ON s.id = t.store_id
    WHERE s.org_id = ? AND t.account_id = ? AND t.cashier_id <> ? LIMIT 1`, [orgId, a.userId, a.userId]);
  return !acting;
}

/** _person_name */
async function personName(a: Access, userId: string): Promise<string | null> {
  const u = await one<Row>(a.db, 'SELECT first_name, last_name, email FROM users WHERE id = ?', [userId]);
  if (!u) return null;
  const full = [u.first_name, u.last_name].filter((x) => x != null).join(' ').trim();
  if (full) return full;
  const local = String(u.email ?? '').split('@')[0];
  return local || 'Staff member';
}

/** get_my_onboarding's insert: make sure the user has an onboarding row for the product */
async function ensureOnboarding(a: Access, userId: string, product: string): Promise<void> {
  await new Tx(a.db, userId).sql(`INSERT INTO onboarding_progress (user_id, product_id, state) VALUES (?, ?, 'account_ready')
    ON CONFLICT (user_id, product_id) DO NOTHING`, userId, product).run();
}

// ---------- onboarding ----------

const getMyOnboarding: RpcHandler = async (a, args) => {
  const me = needUser(a);
  const product = await productId(a, productKeyArg(args));
  if (!product) throw new RpcError('Unknown product');
  await ensureOnboarding(a, me, product);
  return one(a.db, 'SELECT * FROM onboarding_progress WHERE user_id = ? AND product_id = ?', [me, product], 'onboarding_progress');
};

const RACE = 'team:onboarding-already-created';

/**
 * add_branch: the owner opens another branch of their current business. The
 * plan's branch limit counts (product_plans.store_limit: -1 or empty = no limit).
 * The new branch gets its own settings, and the owner as its owner.
 */
const addBranch: RpcHandler = async (a, args) => {
  const me = needUser(a);
  const name = pgTrim(String(args.p_name ?? ''));
  if (name.length < 2) throw new RpcError('Enter a store name');
  if (name.length > 80) throw new RpcError('Use a shorter store name');
  const org = await one<{ id: string; owner_id: string; timezone: string | null }>(a.db,
    'SELECT o.id, o.owner_id, o.timezone FROM users u JOIN organizations o ON o.id = u.current_org_id WHERE u.id = ?', [me]);
  if (!org) throw new RpcError('No business is linked to your account');
  if (org.owner_id !== me) throw new RpcError('Only the business owner can add a store');
  if (await one(a.db, 'SELECT 1 AS ok FROM stores WHERE org_id = ? AND lower(name) = lower(?)', [org.id, name])) throw new RpcError(`You already have a store called ${name}`);
  const plan = await one<{ name: string; store_limit: number | null }>(a.db, `SELECT pp.name, pp.store_limit FROM organization_products op
    JOIN platform_products p ON p.id = op.product_id AND p.key = 'trackoja' JOIN product_plans pp ON pp.id = op.plan_id WHERE op.org_id = ?`, [org.id]);
  const used = Number((await one<{ n: number }>(a.db, "SELECT count(*) AS n FROM stores WHERE org_id = ? AND status <> 'archived'", [org.id]))?.n ?? 0);
  const limit = plan?.store_limit == null ? null : Number(plan.store_limit);
  if (limit != null && limit > 0 && used >= limit) {
    throw new RpcError(`Your ${plan!.name} plan includes ${limit} ${limit === 1 ? 'store' : 'stores'}. Choose a bigger plan in Billing to add another.`);
  }
  const role = await one<{ id: string }>(a.db, "SELECT id FROM roles WHERE name = 'owner' AND is_system = 1 ORDER BY created_at LIMIT 1");
  if (!role) throw new RpcError('Owner role is not configured');
  await guardWrite(a);
  const store = uuid();
  const now = nowOf(a);
  const tx = new Tx(a.db, me);
  tx.insert('stores', {
    id: store, org_id: org.id, name, slug: `${slugPart(name)}-${randomHex(4)}`, created_by: me, status: 'active',
    timezone: org.timezone ?? 'Africa/Lagos', currency: 'NGN', address: args.p_address == null ? null : pgTrim(String(args.p_address)) || null,
    phone: args.p_phone == null ? null : pgTrim(String(args.p_phone)) || null,
  });
  tx.sql(`INSERT INTO store_members (store_id, user_id, role_id, status, accepted_at) VALUES (?, ?, ?, 'active', ?) ON CONFLICT (store_id, user_id) DO NOTHING`, store, me, role.id, now);
  tx.sql('INSERT INTO store_settings (store_id) VALUES (?) ON CONFLICT (store_id) DO NOTHING', store);
  tx.insert('audit_logs', { actor_id: me, org_id: org.id, store_id: store, action: 'BRANCH_ADDED', resource_type: 'store', resource_id: store, resource_name: name, status: 'success' });
  await tx.run();
  return fromDb('stores', (await one<Row>(a.db, 'SELECT * FROM stores WHERE id = ?', [store]))!);
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ROLE_WORDS: Record<string, string> = { owner: 'owner', manager: 'a manager', cashier: 'a cashier', inventory_officer: 'an inventory officer' };

/**
 * invite_staff_member: add an invitation to a branch and email the person. They
 * join by signing up or signing in with that email (accept_pending_invitations).
 * Returns the invitation and whether the email went out.
 */
const inviteStaffMember: RpcHandler = async (a, args) => {
  const me = needUser(a);
  const storeId = String(args.p_store_id ?? '');
  const email = pgTrim(String(args.p_email ?? '')).toLowerCase();
  const roleId = String(args.p_role_id ?? '');
  if (!EMAIL_RE.test(email)) throw new RpcError('Enter a valid email address');
  await requirePermission(a, storeId, 'member:invite', 'You can’t invite staff to this store');
  const store = await one<{ id: string; name: string; org_id: string; business: string }>(a.db,
    'SELECT s.id, s.name, s.org_id, o.name AS business FROM stores s JOIN organizations o ON o.id = s.org_id WHERE s.id = ?', [storeId]);
  if (!store) throw new RpcError('Store not found', 404);
  const role = await one<{ id: string; name: string }>(a.db, 'SELECT id, name FROM roles WHERE id = ? AND (org_id IS NULL OR org_id = ?)', [roleId, store.org_id]);
  if (!role) throw new RpcError('Choose a role');
  if (role.name === 'owner') throw new RpcError('A store can only have one owner');
  const existing = await one<{ status: string }>(a.db, `SELECT sm.status FROM store_members sm LEFT JOIN users u ON u.id = sm.user_id
    WHERE sm.store_id = ? AND (lower(sm.invited_email) = ? OR lower(u.email) = ?) AND sm.status IN ('active', 'invited') LIMIT 1`, [storeId, email, email]);
  if (existing?.status === 'active') throw new RpcError('This person is already on your staff');
  if (existing?.status === 'invited') throw new RpcError('This person already has an invitation. They join by signing up with this email.');
  await guardWrite(a);
  const id = uuid();
  const tx = new Tx(a.db, me);
  tx.insert('store_members', { id, store_id: storeId, role_id: role.id, invited_email: email, invited_by: me, invited_at: nowOf(a), status: 'invited' });
  tx.insert('audit_logs', { actor_id: me, org_id: store.org_id, store_id: storeId, action: 'STAFF_INVITED', resource_type: 'store_member', resource_id: id, resource_name: email, status: 'success' });
  await tx.run();

  let emailed = false;
  const send = mailer();
  if (send) {
    const inviter = await one<{ name: string | null; email: string | null }>(a.db,
      "SELECT trim(coalesce(first_name, '') || ' ' || coalesce(last_name, '')) AS name, email FROM users WHERE id = ?", [me]);
    const mail = inviteEmail({
      business: store.business, branch: store.name, inviter: inviter?.name || inviter?.email || 'Your manager',
      role: ROLE_WORDS[role.name] ?? role.name, to: email, appUrl: appSite(),
    });
    try { await send({ to: email, ...mail }); emailed = true; } catch (e) { console.error('invite email', e); }
  }
  const row = (await one<Row>(a.db, 'SELECT * FROM store_members WHERE id = ?', [id]))!;
  return { ...fromDb('store_members', row), emailed };
};

const createOnboardingBusiness: RpcHandler = async (a, args) => {
  const me = needUser(a);
  const businessName = pgTrim(String(args.p_business_name ?? ''));
  const storeName = pgTrim(String(args.p_store_name ?? ''));
  if (businessName.length < 2 || storeName.length < 2) throw new RpcError('Business and store names are required');
  // kept as sent: Postgres stored an empty category as '' (str() would turn it into null)
  const category = args.p_business_category == null ? null : String(args.p_business_category);
  const timezone = args.p_timezone === undefined ? 'Africa/Lagos' : (args.p_timezone as string | null);
  const billingEmail = args.p_billing_email == null ? null : pgTrim(String(args.p_billing_email)) || null;
  const product = await productId(a, productKeyArg(args));
  if (!product) throw new RpcError('Unknown product');
  await ensureOnboarding(a, me, product);

  const progressOf = () => one<Row>(a.db, 'SELECT * FROM onboarding_progress WHERE user_id = ? AND product_id = ?', [me, product]);
  const resumed = (p: Row) => ({ org_id: p.org_id, store_id: p.store_id, state: p.state, resumed: true });
  const progress = (await progressOf())!;
  if (progress.org_id != null) return resumed(progress);

  const role = await one<{ id: string }>(a.db, "SELECT id FROM roles WHERE name = 'owner' AND is_system = 1 ORDER BY created_at LIMIT 1");
  if (!role) throw new RpcError('Owner role is not configured');
  await guardWrite(a);

  const org = uuid();
  const store = uuid();
  const now = nowOf(a);
  const tx = new Tx(a.db, me);
  // Postgres locked the onboarding row; here the batch stops if another call got there first
  tx.assert(RACE, '(SELECT org_id FROM onboarding_progress WHERE id = ?) IS NULL', progress.id);
  // the insert triggers add the Starter subscription and the pending TrackOja entitlement
  tx.insert('organizations', {
    id: org, name: businessName, slug: `${slugPart(businessName)}-${randomHex(6)}`, owner_id: me, billing_email: billingEmail,
    billing_status: 'suspended', trial_ends_at: null, timezone, business_category: category,
  });
  tx.sql(`INSERT INTO organization_members (org_id, user_id, role, accepted_at) VALUES (?, ?, 'owner', ?) ON CONFLICT (org_id, user_id) DO NOTHING`, org, me, now);
  tx.insert('stores', { id: store, org_id: org, name: storeName, slug: `${slugPart(storeName)}-${randomHex(4)}`, created_by: me, status: 'active', timezone, currency: 'NGN' });
  tx.sql(`INSERT INTO store_members (store_id, user_id, role_id, status, accepted_at) VALUES (?, ?, ?, 'active', ?) ON CONFLICT (store_id, user_id) DO NOTHING`, store, me, role.id, now);
  tx.sql('INSERT INTO store_settings (store_id) VALUES (?) ON CONFLICT (store_id) DO NOTHING', store);
  tx.sql('UPDATE users SET current_org_id = ?, current_store_id = ? WHERE id = ?', org, store, me);
  tx.sql(`INSERT INTO organization_products (org_id, product_id, status, source, currency) VALUES (?, ?, 'pending', 'payment', 'NGN')
    ON CONFLICT (org_id, product_id) DO NOTHING`, org, product);
  tx.sql(`UPDATE onboarding_progress SET org_id = ?, store_id = ?, business_category = ?, state = 'business_profile_completed' WHERE id = ?`, org, store, category, progress.id);
  try {
    await tx.run();
  } catch (err) {
    if (err instanceof Error && err.message === RACE) { const p = await progressOf(); if (p?.org_id != null) return resumed(p); }
    throw err;
  }
  a.reset();
  return { org_id: org, store_id: store, state: 'business_profile_completed', resumed: false };
};

// ---------- invitations and permissions ----------

const acceptPendingInvitations: RpcHandler = async (a) => {
  const me = needUser(a);
  const user = await one<{ email: string | null }>(a.db, 'SELECT email FROM users WHERE id = ?', [me]);
  if (!user?.email) return [];
  const invites = await all<{ id: string; store_id: string; org_id: string }>(a.db, `SELECT sm.id, sm.store_id, s.org_id FROM store_members sm JOIN stores s ON s.id = sm.store_id
    WHERE sm.status = 'invited' AND lower(sm.invited_email) = lower(?) ORDER BY sm.created_at, sm.id`, [user.email]);
  if (invites.length === 0) return [];
  await guardWrite(a);
  const now = nowOf(a);
  const tx = new Tx(a.db, me);
  for (const inv of invites) {
    tx.sql(`UPDATE store_members SET user_id = ?, status = 'active', accepted_at = ?, joined_at = ? WHERE id = ? AND status = 'invited'`, me, now, now, inv.id);
    tx.sql(`INSERT INTO organization_members (org_id, user_id, role, accepted_at) VALUES (?, ?, 'member', ?) ON CONFLICT (org_id, user_id) DO NOTHING`, inv.org_id, me, now);
  }
  tx.sql('UPDATE users SET current_org_id = COALESCE(current_org_id, ?), current_store_id = COALESCE(current_store_id, ?) WHERE id = ?', invites[0].org_id, invites[0].store_id, me);
  await tx.run();
  a.reset();
  const ids = invites.map((i) => i.id);
  const rows = await all<Row>(a.db, `SELECT * FROM store_members WHERE id IN (${ids.map(() => '?').join(', ')}) AND user_id = ?`, [...ids, me], 'store_members');
  const order = new Map(ids.map((id, i) => [id, i]));
  return rows.sort((x, y) => order.get(String(x.id))! - order.get(String(y.id))!);
};

const getMyPermissions: RpcHandler = async (a, args) => {
  const storeId = str(args, 'p_store_id');
  const me = storeId ? await a.effectiveUserId(storeId) : a.userId;
  let role: Row | null = null;
  if (storeId && me) {
    role = await one<Row>(a.db, `SELECT r.* FROM store_members m JOIN roles r ON r.id = m.role_id WHERE m.store_id = ? AND m.user_id = ? AND m.status = 'active'`, [storeId, me], 'roles');
    if (role) { delete role.created_at; delete role.updated_at; }
  }
  const acting = me != null && me !== a.userId ? { user_id: me, name: await personName(a, me) } : null;
  const perms = await all<Row>(a.db, 'SELECT id, name, resource, action, description, category FROM permissions ORDER BY name');
  const permissions: Row[] = [];
  for (const p of perms) if (await a.can(storeId, String(p.name))) permissions.push(p);
  return { role, acting, permissions };
};

const userHasPermission: RpcHandler = async (a, args) => {
  const userId = str(args, 'p_user_id');
  const storeId = str(args, 'p_store_id');
  const permission = str(args, 'p_permission_name');
  if (!userId || !storeId || !permission) return false;
  const who = userId === a.userId ? a : new Access(a.db, userId, () => clockMs(a));
  return who.can(storeId, permission);
};

// ---------- where the app sends you after sign-in ----------

/** Businesses the user owns or belongs to */
const MY_ORGS = `FROM organizations o LEFT JOIN organization_members om ON om.org_id = o.id AND om.user_id = ?1
  WHERE o.owner_id = ?1 OR om.user_id = ?1`;

const listMyWorkspaces: RpcHandler = async (a) => {
  if (!a.userId) return [];
  const rows = await all<Row>(a.db, `SELECT o.id AS org_id, o.name AS org_name, COALESCE(om.role, 'owner') AS role,
      (SELECT s.id FROM stores s LEFT JOIN store_members sm ON sm.store_id = s.id AND sm.user_id = ?1
        WHERE s.org_id = o.id AND s.status = 'active' AND (o.owner_id = ?1 OR sm.status = 'active') ORDER BY s.created_at LIMIT 1) AS store_id,
      (SELECT s.name FROM stores s LEFT JOIN store_members sm ON sm.store_id = s.id AND sm.user_id = ?1
        WHERE s.org_id = o.id AND s.status = 'active' AND (o.owner_id = ?1 OR sm.status = 'active') ORDER BY s.created_at LIMIT 1) AS store_name,
      EXISTS (SELECT 1 FROM organization_products op JOIN platform_products p ON p.id = op.product_id
        WHERE op.org_id = o.id AND p.key = 'trackoja' AND op.status = 'active' AND (op.expires_at IS NULL OR op.expires_at > ?2)) AS has_access
    ${MY_ORGS} ORDER BY o.name`, [a.userId, nowOf(a)]);
  return rows.map((r) => ({ ...r, has_access: Boolean(r.has_access) }));
};

/** Several reads in one trip to the database (D1 batch); each result's rows */
async function reads(a: Access, queries: Array<[string, unknown[]]>): Promise<Row[][]> {
  const results = await a.db.batch(queries.map(([sql, params]) => a.db.prepare(sql).bind(...params)));
  return results.map((r) => (r.results ?? []) as Row[]);
}

const PRODUCT_SQL = "(SELECT id FROM platform_products WHERE key = 'trackoja')";

/**
 * Where the app sends you after sign-in. Runs on every app start, so the reads
 * go in two batched trips (who you are, then your business) instead of one
 * trip each.
 */
async function resolveEntry(a: Access): Promise<Row> {
  const me = needUser(a);
  const [profileRows, productRows, orgRows, firstOrgRows, progressRows] = await reads(a, [
    ['SELECT * FROM users WHERE id = ?', [me]],
    [`SELECT ${PRODUCT_SQL} AS id`, []],
    // how many businesses, and whether the current one is still yours
    [`SELECT count(DISTINCT o.id) AS n, MAX(CASE WHEN o.id = (SELECT current_org_id FROM users WHERE id = ?1) THEN 1 ELSE 0 END) AS current_ok ${MY_ORGS}`, [me]],
    [`SELECT o.id ${MY_ORGS} ORDER BY o.created_at LIMIT 1`, [me]],
    [`SELECT * FROM onboarding_progress WHERE user_id = ? AND product_id = ${PRODUCT_SQL} ORDER BY created_at DESC LIMIT 1`, [me]],
  ]);
  if (!profileRows[0]) throw new RpcError('User profile is not ready');
  const profile = fromDb('users', profileRows[0]);
  const isAdmin = profile.is_platform_admin === true;
  const product = (productRows[0]?.id as string | null) ?? null;
  if (!product) throw new RpcError('TrackOja product is not configured');
  const now = nowOf(a);
  const progress = progressRows[0] ? fromDb('onboarding_progress', progressRows[0]) : null;

  const orgCount = Number(orgRows[0]?.n ?? 0);
  let org = profile.current_org_id != null && Number(orgRows[0]?.current_ok ?? 0) === 1 ? String(profile.current_org_id) : null;

  if (org == null && orgCount === 1) {
    org = (firstOrgRows[0]?.id as string | undefined) ?? null;
  } else if (org == null && orgCount > 1) {
    return {
      kind: isAdmin ? 'platform_admin' : 'workspace_selection_required',
      destination: isAdmin ? '/admin' : '/workspace',
      merchant_kind: 'workspace_selection_required',
      merchant_destination: '/workspace',
      has_access: false,
      current_org_id: null,
      current_store_id: null,
      organization_count: orgCount,
      is_invited_user: false,
    };
  }

  if (org == null) {
    const merchantKind = progress ? 'onboarding_in_progress' : 'new_user';
    return {
      kind: isAdmin ? 'platform_admin' : merchantKind,
      destination: isAdmin ? '/admin' : '/onboarding',
      merchant_kind: merchantKind,
      merchant_destination: '/onboarding',
      has_access: false,
      current_org_id: null,
      current_store_id: null,
      organization_count: 0,
      is_invited_user: false,
      onboarding_state: progress?.state ?? 'account_ready',
    };
  }

  // the business: role, stores, plan and billing, in one trip
  const current = (profile.current_store_id as string | null) ?? null;
  const [roleRows, memberStoreRows, ownerStoreRows, keepRows, entitlementRows, subRows, billingRows] = await reads(a, [
    [`SELECT (SELECT role FROM organization_members WHERE org_id = ?1 AND user_id = ?2) AS role,
      EXISTS (SELECT 1 FROM organizations WHERE id = ?1 AND owner_id = ?2) AS is_owner`, [org, me]],
    [`SELECT sm.store_id FROM store_members sm JOIN stores s ON s.id = sm.store_id
      WHERE sm.user_id = ? AND sm.status = 'active' AND s.org_id = ? ORDER BY sm.accepted_at NULLS LAST, sm.created_at LIMIT 1`, [me, org]],
    ["SELECT id FROM stores WHERE org_id = ? AND status = 'active' ORDER BY created_at LIMIT 1", [org]],
    // is the current store still one of this business's stores the user may use (owners: any)
    [`SELECT 1 AS ok FROM stores s WHERE s.id = ?1 AND s.org_id = ?2 AND (
        EXISTS (SELECT 1 FROM organizations WHERE id = ?2 AND owner_id = ?3) OR (SELECT role FROM organization_members WHERE org_id = ?2 AND user_id = ?3) = 'owner'
        OR EXISTS (SELECT 1 FROM store_members sm WHERE sm.store_id = s.id AND sm.user_id = ?3 AND sm.status = 'active'))`, [current, org, me]],
    ['SELECT * FROM organization_products WHERE org_id = ? AND product_id = ?', [org, product]],
    [`SELECT 1 AS ok FROM subscriptions s WHERE s.org_id = ?1
      AND ((s.status = 'active' AND (s.current_period_end IS NULL OR s.current_period_end > ?2))
        OR (s.status = 'trialing' AND s.trial_end IS NOT NULL AND s.trial_end > ?2)) LIMIT 1`, [org, now]],
    [`SELECT 1 AS ok FROM organizations o WHERE o.id = ?1
      AND (o.billing_status = 'active' OR (o.billing_status = 'trial' AND o.trial_ends_at IS NOT NULL AND o.trial_ends_at > ?2))`, [org, now]],
  ]);
  const roleRow = roleRows[0] as { role: string | null; is_owner: number } | undefined;
  const role = roleRow?.role ?? (Number(roleRow?.is_owner ?? 0) === 1 ? 'owner' : null);

  let store = (memberStoreRows[0]?.store_id as string | undefined) ?? null;
  if (store == null && role === 'owner') store = (ownerStoreRows[0]?.id as string | undefined) ?? null;
  const keep = current != null && keepRows.length > 0;
  const finalStore = keep ? current : store;
  // write only when it changed (most sign-ins land where they were)
  if (profile.current_org_id !== org || profile.current_store_id !== finalStore) {
    await new Tx(a.db, me).sql('UPDATE users SET current_org_id = ?, current_store_id = ? WHERE id = ?', org, finalStore, me).run();
  }

  // product_entitlement_has_access, from the row already read
  const entitlement = entitlementRows[0] ? fromDb('organization_products', entitlementRows[0]) : null;
  let hasAccess = false;
  if (entitlement) {
    if (entitlement.status === 'active' && (entitlement.expires_at == null || String(entitlement.expires_at) > now)) hasAccess = true;
    else if (entitlement.status === 'trialing' && entitlement.source === 'trial' && entitlement.trial_ends_at != null) {
      hasAccess = String(entitlement.trial_ends_at) > now || (await a.billing()).payment_system !== 'LIVE';
    }
  }
  const noTrial = entitlement?.trial_started_at == null;
  if (!hasAccess && noTrial) hasAccess = subRows.length > 0;
  if (!hasAccess && noTrial) hasAccess = billingRows.length > 0;

  let merchantKind: string;
  let merchantDestination: string;
  if (hasAccess) {
    merchantKind = role === 'owner' ? 'existing_user' : 'invited_user';
    merchantDestination = '/dashboard';
  } else if (progress && progress.org_id === org && progress.state !== 'onboarding_completed' && role === 'owner') {
    merchantKind = 'onboarding_in_progress';
    merchantDestination = '/onboarding';
  } else {
    merchantKind = role === 'owner' ? 'billing_action_required' : 'access_restricted';
    merchantDestination = '/billing';
  }

  return {
    kind: isAdmin ? 'platform_admin' : merchantKind,
    destination: isAdmin ? '/admin' : merchantDestination,
    merchant_kind: merchantKind,
    merchant_destination: merchantDestination,
    has_access: hasAccess,
    current_org_id: org,
    current_store_id: finalStore,
    organization_count: orgCount,
    role,
    // Postgres: role <> 'owner', which is null when there is no role
    is_invited_user: role == null ? null : role !== 'owner',
    onboarding_state: progress?.state ?? null,
    entitlement_status: entitlement?.status ?? null,
  };
}

const resolveMyEntry: RpcHandler = async (a) => resolveEntry(a);

const selectMyWorkspace: RpcHandler = async (a, args) => {
  const me = needUser(a);
  const orgId = str(args, 'p_org_id');
  const belongs = orgId && (await one(a.db, `SELECT 1 AS ok FROM organizations o LEFT JOIN organization_members om ON om.org_id = o.id AND om.user_id = ?1
    WHERE o.id = ?2 AND (o.owner_id = ?1 OR om.user_id = ?1)`, [me, orgId]));
  if (!belongs) throw new RpcError('You do not belong to this business');
  const store = (await one<{ id: string }>(a.db, `SELECT s.id FROM stores s LEFT JOIN store_members sm ON sm.store_id = s.id AND sm.user_id = ?1
    WHERE s.org_id = ?2 AND s.status = 'active'
      AND (EXISTS (SELECT 1 FROM organizations o WHERE o.id = ?2 AND o.owner_id = ?1) OR sm.status = 'active')
    ORDER BY s.created_at LIMIT 1`, [me, orgId]))?.id ?? null;
  await new Tx(a.db, me).sql('UPDATE users SET current_org_id = ?, current_store_id = ? WHERE id = ?', orgId, store, me).run();
  return resolveEntry(a);
};

// ---------- deleting a business ----------

const requestBusinessDeletion: RpcHandler = async (a, args) => {
  const orgId = str(args, 'p_org_id');
  const org = orgId ? await one<Row>(a.db, 'SELECT id, name, deletion_due_at FROM organizations WHERE id = ?', [orgId]) : null;
  if (!org || !(await isBusinessOwner(a, orgId!))) throw new RpcError('Only the business owner can delete it');
  const typed = pgTrim(String(args.p_confirm_name ?? '')).toLowerCase();
  if (typed !== pgTrim(String(org.name)).toLowerCase()) throw new RpcError('Type the business name exactly to confirm');
  if (org.deletion_due_at != null) return org.deletion_due_at;
  await guardWrite(a);
  const now = nowOf(a);
  const due = nowIso(clockMs(a) + 30 * 86_400_000);
  const tx = new Tx(a.db, a.userId);
  // only the first request sets the date (Postgres locked the row)
  tx.sql('UPDATE organizations SET deletion_requested_at = ?, deletion_due_at = ?, deletion_requested_by = ?, updated_at = ? WHERE id = ? AND deletion_due_at IS NULL', now, due, a.userId, now, orgId);
  tx.sql(`INSERT INTO audit_logs (actor_id, org_id, action, resource_type, resource_name, details)
    SELECT ?, ?, 'BUSINESS_DELETION_SCHEDULED', 'organization', ?, ? WHERE changes() > 0`, a.userId, orgId, org.name, JSON.stringify({ due_at: due }));
  await tx.run();
  return (await one<{ deletion_due_at: string }>(a.db, 'SELECT deletion_due_at FROM organizations WHERE id = ?', [orgId]))?.deletion_due_at ?? due;
};

const cancelBusinessDeletion: RpcHandler = async (a, args) => {
  const orgId = str(args, 'p_org_id');
  const org = orgId ? await one<Row>(a.db, 'SELECT id, name, deletion_due_at FROM organizations WHERE id = ?', [orgId]) : null;
  if (!org || !(await isBusinessOwner(a, orgId!))) throw new RpcError('Only the business owner can cancel this');
  if (org.deletion_due_at == null) return null;
  await guardWrite(a);
  const now = nowOf(a);
  const tx = new Tx(a.db, a.userId);
  tx.sql('UPDATE organizations SET deletion_requested_at = NULL, deletion_due_at = NULL, deletion_requested_by = NULL, updated_at = ? WHERE id = ? AND deletion_due_at IS NOT NULL', now, orgId);
  tx.sql(`INSERT INTO audit_logs (actor_id, org_id, action, resource_type, resource_name, details)
    SELECT ?, ?, 'BUSINESS_DELETION_CANCELLED', 'organization', ?, '{}' WHERE changes() > 0`, a.userId, orgId, org.name);
  await tx.run();
  return null;
};

const getBusinessDeletion: RpcHandler = async (a, args) => {
  const orgId = str(args, 'p_org_id');
  if (!orgId || !a.userId) return null;
  const org = await one<Row>(a.db, `SELECT o.id, o.name, o.deletion_requested_at, o.deletion_due_at FROM organizations o
    WHERE o.id = ?1 AND (o.owner_id = ?2 OR EXISTS (SELECT 1 FROM organization_members m WHERE m.org_id = o.id AND m.user_id = ?2))`, [orgId, a.userId]);
  if (!org) return null;
  return { owner: await isBusinessOwner(a, orgId), name: org.name, requested_at: org.deletion_requested_at, due_at: org.deletion_due_at };
};

// ---------- downloading a store's data ----------

const exportStoreData: RpcHandler = async (a, args) => {
  const storeId = str(args, 'p_store_id');
  if (!(await a.can(storeId, 'store:update'))) throw new RpcError("Only an owner or manager can download this store's data");
  const list = (table: string, sql: string) => all<Row>(a.db, sql, [storeId], table);
  const store = await one<Row>(a.db, 'SELECT * FROM stores WHERE id = ?', [storeId], 'stores');
  const result = {
    exported_at: nowOf(a),
    store,
    categories: await list('product_categories', 'SELECT * FROM product_categories WHERE store_id = ? ORDER BY name'),
    products: await list('products', 'SELECT * FROM (SELECT * FROM products WHERE store_id = ? LIMIT 50000) ORDER BY name'),
    variants: await list('product_variants', 'SELECT * FROM product_variants WHERE store_id = ? LIMIT 50000'),
    customers: await list('customers', 'SELECT * FROM (SELECT * FROM customers WHERE store_id = ? LIMIT 50000) ORDER BY name'),
    suppliers: await list('suppliers', 'SELECT * FROM suppliers WHERE store_id = ? ORDER BY name'),
    sales: await list('sales', 'SELECT * FROM (SELECT * FROM sales WHERE store_id = ? ORDER BY created_at DESC LIMIT 50000) ORDER BY created_at'),
    sale_items: await list('sale_items', 'SELECT i.* FROM sale_items i JOIN sales x ON x.id = i.sale_id WHERE x.store_id = ? LIMIT 200000'),
    sale_payments: await list('sale_payments', 'SELECT p.* FROM sale_payments p JOIN sales x ON x.id = p.sale_id WHERE x.store_id = ? LIMIT 200000'),
    refunds: await list('refunds', 'SELECT * FROM refunds WHERE store_id = ?'),
    expenses: await list('expenses', 'SELECT * FROM expenses WHERE store_id = ? ORDER BY spent_on'),
    purchases: await list('purchases', 'SELECT * FROM purchases WHERE store_id = ?'),
    stock_movements: await list('inventory_movements', 'SELECT * FROM (SELECT * FROM inventory_movements WHERE store_id = ? ORDER BY created_at DESC LIMIT 100000) ORDER BY created_at'),
  };
  await new Tx(a.db, a.userId).sql(`INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_name, details)
    SELECT ?, s.org_id, s.id, 'DATA_EXPORTED', 'store', s.name, '{}' FROM stores s WHERE s.id = ?`, a.userId, storeId).run();
  return result;
};

// ---------- time in the app ----------

const AREA = /^\/[a-z0-9/:_-]{0,79}$/;
const DAILY_CAP = 57_600; // 16 hours a day per person

const usageAdd: RpcHandler = async (a, args) => {
  const me = a.userId;
  const raw = num(args, 'p_seconds');
  const secs = raw == null ? null : Math.round(raw);
  const area = str(args, 'p_area') ?? '';
  const storeId = str(args, 'p_store_id');
  if (!me || secs == null || secs <= 0 || !AREA.test(area) || !storeId) return null;
  if (await a.isPlatformAdmin()) return null;
  if (!(await one(a.db, "SELECT 1 AS ok FROM store_members WHERE store_id = ? AND user_id = ? AND status = 'active'", [storeId, me]))) return null;
  const day = lagosDate(clockMs(a));
  // the cap is worked out inside the write, so two tabs adding at once can't pass it
  await new Tx(a.db, me).sql(`INSERT INTO usage_daily (user_id, store_id, day, area, seconds)
    SELECT ?1, ?2, ?3, ?4, x.secs FROM (SELECT MIN(?5, 300, MAX(0, ?6 - (SELECT COALESCE(SUM(seconds), 0) FROM usage_daily WHERE user_id = ?1 AND day = ?3))) AS secs) x
    WHERE x.secs > 0
    ON CONFLICT (user_id, store_id, day, area) DO UPDATE SET seconds = usage_daily.seconds + excluded.seconds, updated_at = ?7`,
  me, storeId, day, area, secs, DAILY_CAP, nowOf(a)).run();
  return null;
};

// ---------- deleting an account ----------

const prepareAccountDeletion: RpcHandler = async (a) => {
  const me = needUser(a, 'Sign in to continue');
  const owned = await one<{ names: string | null }>(a.db, `SELECT group_concat(o.name, ', ') AS names FROM organizations o
    WHERE (o.owner_id = ?1 OR EXISTS (SELECT 1 FROM organization_members m WHERE m.org_id = o.id AND m.user_id = ?1 AND m.role = 'owner'))
      AND o.deletion_due_at IS NULL`, [me]);
  if (owned?.names != null) throw new RpcError(`You own ${owned.names}. Delete the business first (or hand it to someone else), then delete your account.`);
  await guardWrite(a);
  const now = nowOf(a);
  const tx = new Tx(a.db, me);
  tx.sql(`INSERT INTO audit_logs (actor_id, action, resource_type, resource_name, details) VALUES (?, 'ACCOUNT_DELETED', 'user', ?, '{}')`, me, me);
  tx.sql('DELETE FROM store_members WHERE user_id = ?', me);
  tx.sql("DELETE FROM organization_members WHERE user_id = ? AND role <> 'owner'", me);
  tx.sql('DELETE FROM usage_daily WHERE user_id = ?', me);
  tx.sql(`UPDATE users SET email = ?, first_name = NULL, last_name = NULL, phone = NULL, avatar_url = NULL, current_org_id = NULL, current_store_id = NULL,
    status = 'inactive', updated_at = ? WHERE id = ?`, `deleted-${me}@deleted.invalid`, now, me);
  await tx.run();
  a.reset();
  return { user_id: me };
};

/**
 * Postgres granted these calls to signed-in users only (not anon), so a call
 * with no session was refused before the function ran.
 */
function signedInOnly(name: string, handler: RpcHandler): RpcHandler {
  return async (a, args) => {
    if (!a.userId) throw new RpcError(`permission denied for function ${name}`, 401, '42501');
    return handler(a, args);
  };
}

// accept_pending_invitations and user_has_permission were also granted to anon
const handlers: Record<string, RpcHandler> = {
  create_onboarding_business: createOnboardingBusiness,
  add_branch: addBranch,
  invite_staff_member: inviteStaffMember,
  accept_pending_invitations: acceptPendingInvitations,
  get_my_permissions: getMyPermissions,
  get_my_onboarding: getMyOnboarding,
  list_my_trackoja_workspaces: listMyWorkspaces,
  select_my_trackoja_workspace: selectMyWorkspace,
  resolve_my_trackoja_entry: resolveMyEntry,
  request_business_deletion: requestBusinessDeletion,
  cancel_business_deletion: cancelBusinessDeletion,
  get_business_deletion: getBusinessDeletion,
  export_store_data: exportStoreData,
  usage_add: usageAdd,
  prepare_account_deletion: prepareAccountDeletion,
  user_has_permission: userHasPermission,
};
const ANON_ALLOWED = new Set(['accept_pending_invitations', 'user_has_permission']);

export const rpcs: Record<string, RpcHandler> = Object.fromEntries(
  Object.entries(handlers).map(([name, h]) => [name, ANON_ALLOWED.has(name) ? h : signedInOnly(name, h)]),
);

