// Named calls for the billing area (plans, trials, checkout, Paystack
// settlement, invoices and receipts), rewritten from the Postgres functions.
// See kit.ts. Triggers for these tables live in migrations/0140_billing.sql:
// the payment guard, the audit rows, and the invoice and receipt issued when a
// payment succeeds.
//
// Three calls (mark_subscription_transaction_failed, record_payment_attempt,
// settle_verified_payment) were only open to the service role in Postgres: the
// Paystack server functions call them. They are in `serviceRpcs` for that
// caller; the public `rpcs` entries refuse everyone else.
import type { RpcHandler } from '../data/rpc';
import { Access, RpcError, Tx, all, fromDb, nowIso, one, uuid, type Args, type Row } from './kit';

// ---------- shared helpers ----------

/** The request clock (tests can fix it); Access keeps it private */
function clockMs(a: Access): number {
  const fn = (a as unknown as { now?: () => number }).now;
  return typeof fn === 'function' ? fn() : Date.now();
}

/** A plain Postgres exception, the way the app reads it */
const fail = (message: string) => new RpcError(message, 400, 'P0001');

function needUser(a: Access): string {
  if (!a.userId) throw fail('Authentication required');
  return a.userId;
}

/** A text argument; `fallback` only when the app left it out (Postgres DEFAULT) */
function textArg(args: Args, key: string, fallback: string | null = null): string | null {
  const v = args[key];
  if (v === undefined) return fallback;
  return v == null ? null : String(v);
}

/** Postgres btrim(): strips spaces only */
const pgTrim = (v: string) => v.replace(/^ +| +$/g, '');

/** How RAISE prints a value with % (NULL shows as <NULL>) */
const raiseText = (v: unknown) => (v == null ? '<NULL>' : String(v));
/** How format('%s') prints a value (NULL shows as nothing) */
const fmtText = (v: unknown) => (v == null ? '' : String(v));

/** A timestamp plus whole calendar months, the way Postgres adds interval '1 month' in UTC */
function addMonthsIso(ms: number, months: number): string {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + months;
  const target = new Date(Date.UTC(y, m, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d.getUTCDate(), lastDay));
  target.setUTCHours(d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds());
  return target.toISOString();
}

/** jsonb ->> on a value already parsed from JSON: text, or the JSON of anything else */
function jsonText(v: unknown): string | null {
  if (v == null) return null;
  return typeof v === 'string' ? v : JSON.stringify(v);
}

/** A JSON column that may still be text */
function asObject(v: unknown): Record<string, unknown> {
  if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  if (typeof v === 'string') { try { const p = JSON.parse(v); if (p && typeof p === 'object' && !Array.isArray(p)) return p; } catch { /* not JSON */ } }
  return {};
}

/** text::integer the way Postgres casts it: whole numbers only, in int4 range */
function pgInt(text: string): number {
  const t = text.trim();
  if (!/^[+-]?\d+$/.test(t)) throw new RpcError(`invalid input syntax for type integer: "${text}"`, 400, '22P02');
  const n = Number(t);
  if (n > 2147483647 || n < -2147483648) throw new RpcError(`value "${text}" is out of range for type integer`, 400, '22003');
  return n;
}

/** (jsonb ->> key)::integer, or null */
function intField(obj: Record<string, unknown>, key: string): number | null {
  const v = obj[key];
  if (v == null) return null;
  return pgInt(jsonText(v)!);
}

/** (jsonb ->> key)::boolean, or null */
function boolField(obj: Record<string, unknown>, key: string): boolean | null {
  const v = obj[key];
  if (v == null) return null;
  if (typeof v === 'boolean') return v;
  const s = String(v).trim().toLowerCase();
  if (['true', 't', 'yes', 'y', 'on', '1'].includes(s)) return true;
  if (['false', 'f', 'no', 'n', 'off', '0'].includes(s)) return false;
  throw new RpcError(`invalid input syntax for type boolean: "${String(v)}"`, 400, '22P02');
}

/**
 * round(amount * 100) for a gateway amount, exact to the kobo the way Postgres
 * NUMERIC does it: decimal arithmetic on the number as written, halves rounded
 * away from zero. (Plain floating point turns 225.005 * 100 into 22500.4999….)
 */
export function minorUnits(v: unknown): number | null {
  if (v == null) return null;
  const s = (typeof v === 'string' ? v : String(v)).trim();
  const m = s.match(/^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i);
  if (!m || (m[2] === '' && (m[3] ?? '') === '')) throw new RpcError(`invalid input syntax for type numeric: "${s}"`, 400, '22P02');
  const sign = m[1] === '-' ? -1n : 1n;
  const digits = (m[2] || '0') + (m[3] ?? '');
  // value = digits * 10^exp; times 100 adds 2 to the exponent
  const exp = Number(m[4] ?? 0) - (m[3] ?? '').length + 2;
  let whole: bigint;
  if (exp >= 0) whole = BigInt(digits) * 10n ** BigInt(exp);
  else {
    const div = 10n ** BigInt(-exp);
    const n = BigInt(digits);
    whole = n / div;
    if ((n % div) * 2n >= div) whole += 1n;
  }
  return Number(sign * whole);
}

/**
 * get_billing_availability(), read the way Postgres read it:
 * payment_system is the setting's text (value #>> '{}'), trial_enabled is true
 * only for JSON true, trial_days is (value::text)::integer, so a value that is
 * not a whole JSON number is an error, as it was in Postgres.
 */
async function billingConfig(a: Access): Promise<{ payment_system: string; trial_enabled: boolean; trial_days: number }> {
  const rows = await all<{ key: string; value: string }>(a.db,
    "SELECT key, value FROM platform_settings WHERE key IN ('billing.payment_system', 'billing.trial_enabled', 'billing.default_trial_days')");
  const raw = (k: string) => rows.find((r) => r.key === k)?.value;
  const parsed = (k: string): unknown => { const v = raw(k); if (v == null) return undefined; try { return JSON.parse(v); } catch { return v; } };
  const ps = parsed('billing.payment_system');
  const days = raw('billing.default_trial_days');
  return {
    payment_system: ps == null ? 'DISABLED' : typeof ps === 'string' ? ps : JSON.stringify(ps),
    trial_enabled: parsed('billing.trial_enabled') === true,
    trial_days: days == null ? 0 : pgInt(String(days)),
  };
}

/** A value stored in a numeric(14,2) column: rounded to 2 places like Postgres, or null */
function numeric14_2(v: unknown): number | null {
  const minor = minorUnits(v);
  if (minor == null) return null;
  if (Math.abs(minor) >= 1e14) throw new RpcError('numeric field overflow', 400, '22003');
  return minor / 100;
}

async function productByKey(a: Access, key: string | null): Promise<Row | null> {
  if (key == null) return null;
  return one<Row>(a.db, 'SELECT * FROM platform_products WHERE key = ?', [key], 'platform_products');
}

/** product_entitlement_has_access(org, product) */
async function entitlementHasAccess(a: Access, orgId: string | null, productId: string | null): Promise<boolean> {
  if (!orgId || !productId) return false;
  const op = await one<Row>(a.db, 'SELECT status, source, expires_at, trial_ends_at FROM organization_products WHERE org_id = ? AND product_id = ?', [orgId, productId]);
  if (!op) return false;
  const now = nowIso(clockMs(a));
  if (op.status === 'active' && (op.expires_at == null || String(op.expires_at) > now)) return true;
  if (op.status === 'trialing' && op.source === 'trial' && op.trial_ends_at != null) {
    return String(op.trial_ends_at) > now || (await billingConfig(a)).payment_system !== 'LIVE';
  }
  return false;
}

/** A subscription_transactions row as Postgres returned it */
async function transactionRow(a: Access, where: string, param: unknown): Promise<Row | null> {
  return one<Row>(a.db, `SELECT * FROM subscription_transactions WHERE ${where}`, [param], 'subscription_transactions');
}

function randomHex(bytes: number): string {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/** Used inside a batch to notice that another request changed the row first */
const RACED = '__billing_raced__';
function isRaced(err: unknown) { return err instanceof Error && err.message === RACED; }

// ---------- plans and availability ----------

/** get_billing_availability() */
async function getBillingAvailability(a: Access) {
  const b = await billingConfig(a);
  return { payment_system: b.payment_system, trial_enabled: b.trial_enabled, trial_days: b.trial_days };
}

/** list_published_plan_versions(p_product_key): the public price list */
async function listPublishedPlanVersions(a: Access, args: Args) {
  const key = textArg(args, 'p_product_key', 'trackoja');
  if (key == null) return [];
  const rows = await all<Row>(a.db, `SELECT v.id AS plan_version_id, v.plan_id, v.version, pr.key AS product_key, pr.name AS product_name, v.plan_key,
      v.display_name, v.description, v.billing_cycle, v.amount_minor, v.setup_fee_minor, v.currency, v.features, v.limits,
      v.activation_policy, v.effective_from, p.is_default, p.sort_order
    FROM product_plan_versions v
    JOIN product_plans p ON p.id = v.plan_id
    JOIN platform_products pr ON pr.id = v.product_id
    WHERE pr.key = ? AND pr.status = 'active' AND pr.visibility = 'public'
      AND p.status = 'active' AND p.is_public = 1 AND p.published_at IS NOT NULL
      AND v.status = 'active' AND v.effective_until IS NULL
      AND v.effective_from <= ?
    ORDER BY p.sort_order, v.display_name, v.billing_cycle`, [key, nowIso(clockMs(a))]);
  return rows.map((r) => ({
    ...r,
    features: JSON.parse(String(r.features)),
    limits: JSON.parse(String(r.limits)),
    activation_policy: JSON.parse(String(r.activation_policy)),
    is_default: Boolean(r.is_default),
  }));
}

// ---------- this business's plan ----------

/** get_my_entitlement(p_product_key): one row, or none when the business has no entitlement */
async function getMyEntitlement(a: Access, args: Args) {
  const actor = needUser(a);
  const raw = textArg(args, 'p_product_key', 'trackoja');
  if (raw == null || pgTrim(raw) === '') throw fail(`Unknown product: ${raw ?? '(none)'}`);
  const product = await productByKey(a, pgTrim(raw));
  if (!product) throw fail(`Unknown product: ${raw}`);

  // The selected workspace, and only if the user owns or belongs to it
  const org = await one<{ id: string; name: string }>(a.db, `SELECT o.id, o.name FROM users u JOIN organizations o ON o.id = u.current_org_id
    WHERE u.id = ? AND (o.owner_id = ? OR EXISTS (SELECT 1 FROM organization_members om WHERE om.org_id = o.id AND om.user_id = ?))`, [actor, actor, actor]);
  if (!org) throw fail('No business is linked to your account');

  const ent = await one<Row>(a.db, 'SELECT * FROM organization_products WHERE org_id = ? AND product_id = ?', [org.id, product.id], 'organization_products');
  if (!ent) return [];
  const plan = ent.plan_id ? await one<Row>(a.db, 'SELECT * FROM product_plans WHERE id = ?', [ent.plan_id], 'product_plans') : null;
  const seats = await one<{ n: number }>(a.db, `SELECT COUNT(DISTINCT sm.user_id) AS n FROM store_members sm JOIN stores s ON s.id = sm.store_id
    WHERE s.org_id = ? AND sm.status = 'active' AND sm.user_id IS NOT NULL`, [org.id]);
  const stores = await one<{ n: number }>(a.db, 'SELECT COUNT(*) AS n FROM stores WHERE org_id = ?', [org.id]);
  const meta = asObject(ent.metadata);
  const due = (ent.expires_at ?? ent.trial_ends_at) as string | null;
  return [{
    org_id: org.id,
    org_name: org.name,
    product_key: product.key,
    product_name: product.name,
    plan_id: ent.plan_id ?? null,
    plan_key: plan?.key ?? null,
    plan_name: plan?.name ?? null,
    status: ent.status,
    source: ent.source,
    agreed_monthly_price: ent.agreed_monthly_price ?? null,
    agreed_annual_price: ent.agreed_annual_price ?? null,
    agreed_user_limit: ent.agreed_user_limit ?? null,
    agreed_store_limit: plan?.store_limit ?? null,
    billing_cycle: jsonText(meta.billing_cycle) ?? plan?.billing_cycle ?? 'monthly',
    currency: ent.currency,
    trial_ends_at: ent.trial_ends_at ?? null,
    activated_at: ent.activated_at ?? null,
    expires_at: ent.expires_at ?? null,
    cancelled_at: ent.cancelled_at ?? null,
    seats_used: Number(seats?.n ?? 0),
    stores_used: Number(stores?.n ?? 0),
    // Whole days, floored: half a day away is 0 (due today), half a day past is -1
    days_remaining: due == null ? null : Math.floor((Date.parse(due) - clockMs(a)) / 86_400_000),
  }];
}

/** get_my_commercial_access(p_product_key) */
async function getMyCommercialAccess(a: Access, args: Args) {
  const actor = needUser(a);
  const key = textArg(args, 'p_product_key', 'trackoja');
  const orgId = (await one<{ current_org_id: string | null }>(a.db, 'SELECT current_org_id FROM users WHERE id = ?', [actor]))?.current_org_id ?? null;
  const productId = ((await productByKey(a, key))?.id as string | undefined) ?? null;
  const state = productId
    ? (await one<{ state: string }>(a.db, 'SELECT state FROM onboarding_progress WHERE user_id = ? AND product_id = ?', [actor, productId]))?.state ?? null
    : null;
  const ent = orgId && productId
    ? await one<Row>(a.db, 'SELECT status, metadata FROM organization_products WHERE org_id = ? AND product_id = ?', [orgId, productId], 'organization_products')
    : null;
  return {
    org_id: orgId,
    onboarding_state: state ?? 'account_ready',
    entitlement_status: ent?.status ?? null,
    has_access: await entitlementHasAccess(a, orgId, productId),
    is_test_data: ent ? boolField(asObject(ent.metadata), 'is_test_data') ?? false : false,
  };
}

// ---------- invoices and receipts ----------

/** The invoices this user may see (Postgres row security on billing_invoices) */
async function canSeeOrgDocuments(a: Access, orgId: string): Promise<boolean> {
  return (await a.orgIds()).includes(orgId) || (await a.isPlatformAdmin());
}

/** get_my_billing_document(p_document_number): by invoice or receipt number, or null */
async function getMyBillingDocument(a: Access, args: Args) {
  const actor = needUser(a);
  const number = textArg(args, 'p_document_number');
  if (number == null || pgTrim(number) === '') return null;

  let invoice = await one<Row>(a.db, 'SELECT * FROM billing_invoices WHERE invoice_number = ?', [number], 'billing_invoices');
  if (invoice && !(await canSeeOrgDocuments(a, String(invoice.org_id)))) invoice = null;
  if (!invoice) {
    const viaReceipt = await one<Row>(a.db, `SELECT i.*, r.org_id AS receipt_org_id FROM billing_receipts r JOIN billing_invoices i ON i.id = r.invoice_id
      WHERE r.receipt_number = ?`, [number]);
    if (viaReceipt && (await canSeeOrgDocuments(a, String(viaReceipt.receipt_org_id))) && (await canSeeOrgDocuments(a, String(viaReceipt.org_id)))) {
      delete viaReceipt.receipt_org_id;
      invoice = fromDb('billing_invoices', viaReceipt);
    }
  }
  // Unknown, or another business's: the same answer, so numbers can't be probed
  if (!invoice) return null;

  let receipt = await one<Row>(a.db, 'SELECT * FROM billing_receipts WHERE invoice_id = ?', [invoice.id], 'billing_receipts');
  if (receipt && !(await canSeeOrgDocuments(a, String(receipt.org_id)))) receipt = null;

  // Reading order: the subscription line, then the setup fee, then anything else
  const lines = await all<Row>(a.db, `SELECT line_type, description, quantity, unit_amount_minor, total_amount_minor FROM billing_invoice_lines
    WHERE invoice_id = ?
    ORDER BY CASE line_type WHEN 'subscription' THEN 1 WHEN 'setup_fee' THEN 2 ELSE 3 END, created_at, description`, [invoice.id]);

  // organizations is readable to members and the owner only
  const business = await one<{ name: string }>(a.db, `SELECT o.name FROM organizations o WHERE o.id = ?
    AND (o.owner_id = ? OR o.id IN (SELECT org_id FROM organization_members WHERE user_id = ?))`, [invoice.org_id, actor, actor]);
  const version = await one<{ display_name: string; billing_cycle: string }>(a.db, 'SELECT display_name, billing_cycle FROM product_plan_versions WHERE id = ?', [invoice.plan_version_id]);
  // The invoice's own reference, else the payment's; payments are visible to the owner only
  const reference = jsonText(asObject(invoice.metadata).reference)
    ?? (await one<{ reference: string }>(a.db, `SELECT t.reference FROM subscription_transactions t WHERE t.id = ?
      AND t.org_id IN (SELECT id FROM organizations WHERE owner_id = ?)`, [invoice.transaction_id, actor]))?.reference ?? null;

  return {
    invoice_number: invoice.invoice_number,
    status: invoice.status,
    is_test_data: Boolean(invoice.is_test_data) || Boolean(receipt?.is_test_data ?? false),
    issued_at: invoice.issued_at,
    paid_at: invoice.paid_at ?? receipt?.paid_at ?? null,
    currency: invoice.currency,
    subtotal_minor: invoice.subtotal_minor,
    total_minor: invoice.total_minor,
    billing_email: invoice.billing_email ?? null,
    business_name: business?.name ?? null,
    plan_name: version?.display_name ?? null,
    billing_cycle: version?.billing_cycle ?? null,
    reference,
    lines,
    receipt: receipt ? {
      receipt_number: receipt.receipt_number,
      amount_minor: receipt.amount_minor,
      currency: receipt.currency,
      payment_mode: receipt.payment_mode,
      provider_reference: receipt.provider_reference ?? null,
      is_test_data: receipt.is_test_data,
      paid_at: receipt.paid_at,
    } : null,
  };
}

/** list_my_billing_documents(p_limit): newest first, 1 to 100 rows */
async function listMyBillingDocuments(a: Access, args: Args) {
  const actor = a.userId;
  const raw = args.p_limit === undefined ? 50 : args.p_limit;
  // LEAST(GREATEST(p_limit, 1), 100): GREATEST skips a NULL, so no limit means 1
  const n = raw == null ? 1 : Math.trunc(Number(raw));
  if (!Number.isFinite(n)) throw new RpcError(`invalid input syntax for type integer: "${String(raw)}"`, 400, '22P02');
  const limit = Math.min(Math.max(n, 1), 100);
  if (!actor) return [];
  const rows = await all<Row>(a.db, `SELECT i.id AS invoice_id, i.invoice_number, r.id AS receipt_id, r.receipt_number, v.display_name AS plan_name, v.billing_cycle,
      i.total_minor, i.currency, i.status, i.is_test_data, i.issued_at, r.paid_at, t.reference, i.billing_email
    FROM billing_invoices i
    JOIN product_plan_versions v ON v.id = i.plan_version_id
    JOIN subscription_transactions t ON t.id = i.transaction_id
    LEFT JOIN billing_receipts r ON r.invoice_id = i.id
    WHERE i.org_id IN (SELECT org_id FROM organization_members WHERE user_id = ?)
    ORDER BY i.issued_at DESC LIMIT ?`, [actor, limit]);
  return rows.map((r) => ({ ...r, is_test_data: Boolean(r.is_test_data) }));
}

// ---------- checkout ----------

/** get_checkout_preview(p_plan_version_id): what the owner will pay */
async function getCheckoutPreview(a: Access, args: Args) {
  const actor = needUser(a);
  let orgId = (await one<{ current_org_id: string | null }>(a.db, 'SELECT current_org_id FROM users WHERE id = ?', [actor]))?.current_org_id ?? null;
  if (!orgId) {
    orgId = (await one<{ org_id: string | null }>(a.db, 'SELECT org_id FROM onboarding_progress WHERE user_id = ? ORDER BY created_at DESC LIMIT 1', [actor]))?.org_id ?? null;
  }
  if (!orgId) throw fail('Create your business before choosing a plan');
  const org = await one<{ billing_email: string | null }>(a.db, 'SELECT billing_email FROM organizations WHERE id = ? AND owner_id = ?', [orgId, actor]);
  if (!org) throw fail('Only the business owner can start checkout');
  const versionId = textArg(args, 'p_plan_version_id');
  const version = versionId
    ? await one<Row>(a.db, "SELECT * FROM product_plan_versions WHERE id = ? AND status = 'active' AND effective_until IS NULL", [versionId], 'product_plan_versions')
    : null;
  if (!version) throw fail('This plan version is not available');

  const hasPaid = Boolean(await one(a.db, `SELECT 1 AS ok FROM subscription_transactions t JOIN product_plan_versions pv ON pv.id = t.plan_version_id
    WHERE t.org_id = ? AND pv.product_id = ? AND t.status = 'success' LIMIT 1`, [orgId, version.product_id]));
  const amount = Number(version.amount_minor);
  const setup = hasPaid ? 0 : Number(version.setup_fee_minor);
  const due = amount + setup;
  return {
    org_id: orgId,
    plan_version_id: version.id,
    plan_id: version.plan_id,
    version: version.version,
    plan_name: version.display_name,
    billing_cycle: version.billing_cycle,
    recurring_amount_minor: amount,
    setup_fee_minor: setup,
    amount_due_minor: due,
    currency: version.currency,
    trial_supported: false,
    trial_days: 0,
    next_billing_date: due === 0 ? null : addMonthsIso(clockMs(a), version.billing_cycle === 'annual' ? 12 : 1),
    billing_email: org.billing_email ?? null,
    is_first_purchase: !hasPaid,
  };
}

/** start_plan_version_checkout(p_plan_version_id): a pending payment for a published plan */
async function startPlanVersionCheckout(a: Access, args: Args) {
  const preview = await getCheckoutPreview(a, args);
  const actor = needUser(a);
  const version = (await one<Row>(a.db, 'SELECT * FROM product_plan_versions WHERE id = ?', [preview.plan_version_id], 'product_plan_versions'))!;
  const now = nowIso(clockMs(a));
  const txnId = uuid();
  const reference = `TKO-${randomHex(18).toUpperCase()}`;
  const tx = new Tx(a.db, actor);

  // The legacy subscription_plans row stays as a mirror for older readers
  tx.sql(`INSERT INTO subscription_plans (name, description, price, currency, billing_interval, trial_days, feature_set, status)
    SELECT ?, ?, ?, ?, ?, 0, ?, 'active'
    WHERE NOT EXISTS (SELECT 1 FROM subscription_plans WHERE lower(name) = lower(?))`,
  version.display_name, version.description ?? null, Number(version.amount_minor) / 100, version.currency,
  version.billing_cycle === 'annual' ? 'yearly' : 'monthly', JSON.stringify({ plan_version_id: version.id }), version.display_name);

  tx.sql(`INSERT INTO subscription_transactions (id, org_id, plan_id, product_plan_id, plan_version_id, reference, amount, amount_minor,
      recurring_amount_minor, setup_fee_amount_minor, currency, status, created_by, billing_cycle, created_at, updated_at)
    VALUES (?, ?, (SELECT id FROM subscription_plans WHERE lower(name) = lower(?) ORDER BY created_at, id LIMIT 1), ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
  txnId, preview.org_id, version.display_name, version.plan_id, version.id, reference, preview.amount_due_minor / 100, preview.amount_due_minor,
  preview.recurring_amount_minor, preview.setup_fee_minor, version.currency, actor, version.billing_cycle, now, now);

  tx.sql(`INSERT INTO onboarding_progress (user_id, product_id, org_id, selected_plan_version_id, state, checkout_reference)
    VALUES (?, ?, ?, ?, 'payment_pending', ?)
    ON CONFLICT (user_id, product_id) DO UPDATE SET selected_plan_version_id = excluded.selected_plan_version_id,
      state = 'payment_pending', checkout_reference = excluded.checkout_reference`,
  actor, version.product_id, preview.org_id, version.id, reference);
  await tx.run();
  return { id: txnId, reference, preview };
}

/** initiate_subscription_checkout(p_org_id, p_plan_id): the older checkout, by legacy plan */
async function initiateSubscriptionCheckout(a: Access, args: Args) {
  const actor = needUser(a);
  const orgId = textArg(args, 'p_org_id');
  const org = orgId ? await one<{ owner_id: string }>(a.db, 'SELECT owner_id FROM organizations WHERE id = ?', [orgId]) : null;
  if (!org) throw fail('Organization not found');
  if (org.owner_id !== actor) throw fail('Only the organization owner can manage billing');
  const planId = textArg(args, 'p_plan_id');
  const plan = planId ? await one<Row>(a.db, "SELECT * FROM subscription_plans WHERE id = ? AND status = 'active'", [planId]) : null;
  if (!plan) throw fail('Plan not found or inactive');

  const id = uuid();
  const now = nowIso(clockMs(a));
  const tx = new Tx(a.db, actor);
  tx.insert('subscription_transactions', {
    id, org_id: orgId, plan_id: planId, reference: `sub_${uuid().replace(/-/g, '')}`, amount: plan.price, currency: plan.currency,
    status: 'pending', created_by: actor, created_at: now, updated_at: now,
  });
  await tx.run();
  return transactionRow(a, 'id = ?', id);
}

// ---------- free trial ----------

/** start_product_trial(p_plan_version_id) */
async function startProductTrial(a: Access, args: Args) {
  const actor = needUser(a);
  const config = await billingConfig(a);
  if (!config.trial_enabled) throw fail('Free trials are currently unavailable');
  const orgId = (await one<{ current_org_id: string | null }>(a.db, 'SELECT current_org_id FROM users WHERE id = ?', [actor]))?.current_org_id ?? null;
  const org = orgId ? await one<{ is_sandbox: number }>(a.db, 'SELECT is_sandbox FROM organizations WHERE id = ? AND owner_id = ?', [orgId, actor]) : null;
  if (!orgId || !org) throw fail('Only the business owner can start a trial');

  const ms = clockMs(a);
  const now = nowIso(ms);
  const versionId = textArg(args, 'p_plan_version_id');
  const version = versionId ? await one<Row>(a.db, `SELECT v.* FROM product_plan_versions v
    JOIN product_plans pp ON pp.id = v.plan_id
    JOIN platform_products p ON p.id = v.product_id
    WHERE v.id = ? AND v.status = 'active' AND v.effective_until IS NULL AND v.effective_from <= ?
      AND pp.status = 'active' AND pp.is_public = 1 AND pp.published_at IS NOT NULL
      AND p.status = 'active' AND p.visibility = 'public'`, [versionId, now], 'product_plan_versions') : null;
  if (!version) throw fail('This plan is not available for a trial');
  const plan = (await one<Row>(a.db, 'SELECT * FROM product_plans WHERE id = ?', [version.plan_id], 'product_plans'))!;
  const productKey = (await one<{ key: string }>(a.db, 'SELECT key FROM platform_products WHERE id = ?', [version.product_id]))?.key ?? null;
  const ent = await one<Row>(a.db, 'SELECT * FROM organization_products WHERE org_id = ? AND product_id = ?', [orgId, version.product_id], 'organization_products');

  if (ent?.trial_started_at != null) {
    if (ent.status === 'trialing') {
      const meta = asObject(ent.metadata);
      return { plan_name: jsonText(meta.trial_plan_name) ?? plan.name, trial_ends_at: ent.trial_ends_at ?? null, trial_days: meta.trial_days ?? null, resumed: true };
    }
    throw fail('This business has already used its trial. Contact support for assistance');
  }
  if (ent && ent.status !== 'pending') throw fail('An existing subscription cannot be replaced by a free trial');
  if (await one(a.db, "SELECT 1 AS ok FROM subscription_transactions WHERE org_id = ? AND status = 'success' LIMIT 1", [orgId])) {
    throw fail('This business already has a payment history. Contact support to change its plan');
  }
  const limits = asObject(version.limits);
  const userLimit = intField(limits, 'users');
  if (userLimit != null && userLimit > 0) {
    const team = await one<{ n: number }>(a.db, `SELECT COUNT(DISTINCT sm.user_id) AS n FROM store_members sm JOIN stores st ON st.id = sm.store_id
      WHERE st.org_id = ? AND sm.status = 'active'`, [orgId]);
    if (Number(team?.n ?? 0) > userLimit) throw fail('This plan has fewer seats than your current team. Choose a larger plan');
  }

  const end = nowIso(ms + config.trial_days * 86_400_000);
  const monthly = version.billing_cycle === 'monthly' ? Number(version.amount_minor) / 100 : plan.monthly_price ?? null;
  const annual = version.billing_cycle === 'annual' ? Number(version.amount_minor) / 100 : plan.annual_price ?? null;
  const addMeta = {
    plan_version_id: version.id, billing_cycle: version.billing_cycle, trial_days: config.trial_days, trial_plan_name: version.display_name,
    features: version.features, limits: version.limits, entitlements: version.entitlements,
  };
  const entId = (ent?.id as string | undefined) ?? uuid();
  const alreadyUsed = 'This business has already used its trial. Contact support for assistance';
  const tx = new Tx(a.db, actor);
  // Postgres locked the business row so a double tap started one trial. Here the
  // write itself only succeeds while the trial is still unused.
  tx.assert('This business already has a payment history. Contact support to change its plan',
    "NOT EXISTS (SELECT 1 FROM subscription_transactions WHERE org_id = ? AND status = 'success')", orgId);
  if (ent) {
    tx.update('organization_products', {
      plan_id: version.plan_id, status: 'trialing', source: 'trial', agreed_monthly_price: monthly, agreed_annual_price: annual,
      agreed_user_limit: userLimit, currency: version.currency, trial_started_at: now, trial_ends_at: end, trial_activated_by: actor,
      activated_at: now, expires_at: end, metadata: { ...asObject(ent.metadata), ...addMeta },
    }, "id = ? AND trial_started_at IS NULL AND status = 'pending'", entId);
  } else {
    tx.sql(`INSERT INTO organization_products (id, org_id, product_id, plan_id, status, source, agreed_monthly_price, agreed_annual_price, agreed_user_limit,
        currency, trial_started_at, trial_ends_at, trial_activated_by, activated_at, expires_at, is_sandbox, metadata)
      VALUES (?, ?, ?, ?, 'trialing', 'trial', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (org_id, product_id) DO NOTHING`,
    entId, orgId, version.product_id, version.plan_id, monthly, annual, userLimit, version.currency, now, end, actor, now, end, org.is_sandbox ? 1 : 0, JSON.stringify(addMeta));
  }
  tx.assertChanged(RACED);
  // The older columns describe a trial, never a paid subscription
  if (productKey === 'trackoja') {
    tx.sql("UPDATE organizations SET billing_status = 'trial', trial_ends_at = ? WHERE id = ?", end, orgId);
    tx.sql(`UPDATE subscriptions SET status = 'trialing', trial_end = ?, current_period_end = ?, metadata = json_set(metadata, '$.trial_plan_version_id', ?)
      WHERE org_id = ? AND status = 'trialing'`, end, end, version.id, orgId);
  }
  tx.sql(`UPDATE onboarding_progress SET selected_plan_version_id = ?, state = 'onboarding_completed', completed_at = ?, checkout_reference = NULL
    WHERE user_id = ? AND product_id = ? AND org_id = ?`, version.id, now, actor, version.product_id, orgId);
  tx.insert('audit_logs', {
    actor_id: actor, org_id: orgId, store_id: null, action: 'PRODUCT_TRIAL_STARTED', resource_type: 'organization_product', resource_id: entId,
    resource_name: version.display_name, changes: null, details: { plan_version_id: version.id, trial_ends_at: end },
  });
  try {
    await tx.run();
  } catch (err) {
    // Another tap started (or finished) the trial first: answer as Postgres would have after waiting
    if (isRaced(err)) return startProductTrial(a, args);
    throw err;
  }
  return { plan_name: version.display_name, trial_ends_at: end, trial_days: config.trial_days, resumed: false };
}

// ---------- Paystack server calls (service role only) ----------

/** mark_subscription_transaction_failed(p_reference, p_paystack_data) */
async function markSubscriptionTransactionFailed(a: Access, args: Args) {
  const reference = textArg(args, 'p_reference');
  const txn = reference == null ? null : await transactionRow(a, 'reference = ?', reference);
  if (!txn) throw fail(`Transaction not found for reference ${raiseText(reference)}`);
  if (txn.status !== 'pending') return txn;
  const tx = new Tx(a.db, a.userId);
  // Only while still pending: a settlement that got there first wins, as with FOR UPDATE
  tx.update('subscription_transactions', { status: 'failed', paystack_data: args.p_paystack_data ?? null }, "id = ? AND status = 'pending'", txn.id);
  await tx.run();
  return transactionRow(a, 'id = ?', txn.id);
}

const PAYMENT_MODES = ['live', 'test', 'mock'];
const ENVIRONMENTS = ['production', 'staging', 'development'];

/** record_payment_attempt(...): stamp the pending payment with the gateway mode and the amount expected */
async function recordPaymentAttempt(a: Access, args: Args) {
  // numeric(14,2): Postgres cast the argument before the body ran, and stored it
  // rounded to the kobo (halves away from zero)
  const expected = numeric14_2(args.p_expected_amount);
  const mode = textArg(args, 'p_payment_mode');
  if (mode == null || !PAYMENT_MODES.includes(mode)) throw fail(`Unsupported payment mode: ${mode ?? '(none)'}`);
  const env = textArg(args, 'p_environment');
  if (env == null || !ENVIRONMENTS.includes(env)) throw fail(`Unsupported environment: ${env ?? '(none)'}`);
  const reference = textArg(args, 'p_reference');
  const txn = reference == null ? null : await transactionRow(a, 'reference = ?', reference);
  if (!txn) throw fail(`Transaction not found for reference ${raiseText(reference)}`);
  if (txn.status !== 'pending') throw fail(`Transaction ${reference} is already ${txn.status} and cannot be initialized again`);
  // Re-initializing must not be a way to downgrade a live attempt to a mock one
  if (txn.payment_mode != null && txn.payment_mode !== mode) {
    throw fail(`Transaction ${reference} was started in ${txn.payment_mode} mode and cannot be re-initialized as ${mode}`);
  }

  const tx = new Tx(a.db, a.userId);
  // The same checks again at write time, in case another call changed the row meanwhile
  tx.sql(`INSERT INTO _assert (msg) SELECT 'Transaction ' || ? || ' is already ' || status || ' and cannot be initialized again'
    FROM subscription_transactions WHERE id = ? AND status <> 'pending'`, reference, txn.id);
  tx.sql(`INSERT INTO _assert (msg) SELECT 'Transaction ' || ? || ' was started in ' || payment_mode || ' mode and cannot be re-initialized as ' || ?
    FROM subscription_transactions WHERE id = ? AND payment_mode IS NOT NULL AND payment_mode <> ?`, reference, mode, txn.id, mode);
  tx.sql(`UPDATE subscription_transactions SET payment_mode = ?, environment = ?, expected_amount = ?, expected_currency = ?,
      gateway_reference = COALESCE(?, gateway_reference), is_test_data = ? WHERE id = ?`,
  mode, env, expected, textArg(args, 'p_expected_currency'), textArg(args, 'p_gateway_reference'), mode !== 'live' ? 1 : 0, txn.id);
  await tx.run();
  return transactionRow(a, 'id = ?', txn.id);
}

const SETTLED_BY = ['webhook', 'callback', 'mock'];

/**
 * settle_verified_payment(...): check a gateway's confirmation against the
 * pending payment and, if every check passes, activate the plan
 * (activate_subscription). A refusal is returned, not raised, so its record
 * is kept.
 */
async function settleVerifiedPayment(a: Access, args: Args, attempt = 0): Promise<unknown> {
  // Postgres cast the numeric and timestamptz arguments before the body ran
  // round(p_gateway_amount * 100), exact to the kobo
  const gatewayMinor = minorUnits(args.p_gateway_amount);
  // timestamptz: stored as a UTC ISO string whatever offset the caller wrote
  const paidRaw = textArg(args, 'p_paid_at');
  const paidAt = paidRaw == null ? null : Number.isNaN(Date.parse(paidRaw)) ? (() => { throw new RpcError(`invalid input syntax for type timestamp with time zone: "${paidRaw}"`, 400, '22007'); })() : nowIso(Date.parse(paidRaw));
  const settledBy = textArg(args, 'p_settled_by', 'webhook');
  if (settledBy == null || !SETTLED_BY.includes(settledBy)) throw fail(`Unknown settlement path: ${settledBy ?? '(none)'}`);
  const reference = textArg(args, 'p_reference');
  const txn = reference == null ? null : await transactionRow(a, 'reference = ?', reference);
  if (!txn) throw fail(`Transaction not found for reference ${raiseText(reference)}`);

  // Already settled (a webhook and a callback can both arrive): the same answer, nothing done again
  if (txn.status === 'success') {
    const sub = await one<{ id: string }>(a.db, 'SELECT id FROM subscriptions WHERE org_id = ?', [txn.org_id]);
    return {
      settled: true, already_settled: true, refused: false, reason: null, subscription_id: sub?.id ?? null,
      status: txn.status, payment_mode: txn.payment_mode ?? null, is_test_data: txn.is_test_data,
    };
  }
  if (txn.status !== 'pending') throw fail(`Transaction ${reference} is ${txn.status} and cannot be settled`);

  const data = args.p_gateway_data ?? null;
  const dataObj = data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : null;
  const metaObj = dataObj?.metadata && typeof dataObj.metadata === 'object' && !Array.isArray(dataObj.metadata) ? dataObj.metadata as Record<string, unknown> : null;
  const gatewayOrg = jsonText(dataObj?.org_id) ?? jsonText(metaObj?.org_id);
  const gatewayVersion = jsonText(metaObj?.plan_version_id);
  const mode = textArg(args, 'p_payment_mode');
  const env = textArg(args, 'p_environment');
  const currency = textArg(args, 'p_gateway_currency');

  // Every check, in the order Postgres made them
  const mismatches: string[] = [];
  if (txn.payment_mode == null) mismatches.push('the attempt was never initialized against a gateway');
  else if (txn.payment_mode !== mode) mismatches.push(`mode is ${fmtText(txn.payment_mode)} but settlement is ${fmtText(mode)}`);
  if ((txn.environment ?? null) !== env) mismatches.push(`environment is ${fmtText(txn.environment)} but settlement is ${fmtText(env)}`);
  const expectedMinor = txn.amount_minor == null ? null : Number(txn.amount_minor);
  if (expectedMinor == null || gatewayMinor == null || expectedMinor !== gatewayMinor) {
    mismatches.push(`expected ${expectedMinor ?? 'nothing'} minor units but gateway reports ${gatewayMinor ?? 'nothing'}`);
  }
  if (txn.currency == null || currency == null || pgTrim(currency).toUpperCase() !== pgTrim(String(txn.currency)).toUpperCase()) {
    mismatches.push(`expected ${txn.currency ?? 'nothing'} but gateway reports ${currency ?? 'nothing'}`);
  }
  if (gatewayOrg == null || gatewayOrg !== txn.org_id) mismatches.push('gateway business does not match the pending attempt');
  if (txn.plan_version_id == null || gatewayVersion == null || gatewayVersion !== txn.plan_version_id) {
    mismatches.push('gateway plan version does not match the pending attempt');
  }
  if (txn.plan_version_id == null || !(await one(a.db, 'SELECT 1 AS ok FROM product_plan_versions WHERE id = ?', [txn.plan_version_id]))) {
    mismatches.push('the purchased plan version does not exist');
  }

  const ms = clockMs(a);
  const now = nowIso(ms);
  const dataText = data == null ? null : JSON.stringify(data);
  const tx = new Tx(a.db, a.userId);

  // Refused: record it and return it, so the record survives
  if (mismatches.length) {
    const reason = mismatches.join('; ');
    tx.sql(`UPDATE subscription_transactions SET status = 'failed', failure_reason = ?, verification_data = ?, updated_at = ?
      WHERE id = ? AND status = 'pending'`, reason, dataText ?? '{}', now, txn.id);
    tx.assertChanged(RACED);
    try { await tx.run(); } catch (err) { if (isRaced(err) && attempt < 3) return settleVerifiedPayment(a, args, attempt + 1); throw err; }
    return {
      settled: false, already_settled: false, refused: true, reason, mismatches, subscription_id: null,
      status: 'failed', payment_mode: txn.payment_mode ?? null, is_test_data: txn.is_test_data,
    };
  }

  // ---- Verified: record the evidence, then activate_subscription ----
  const gatewayRef = textArg(args, 'p_gateway_reference');
  const plan = await one<Row>(a.db, 'SELECT * FROM subscription_plans WHERE id = ?', [txn.plan_id]);
  if (!plan) throw fail(`Plan not found for transaction ${reference}`);
  const cycle = (txn.billing_cycle as string | null) ?? (plan.billing_interval === 'yearly' || plan.billing_interval === 'annual' ? 'annual' : 'monthly');
  const periodEnd = addMonthsIso(ms, cycle === 'annual' ? 12 : 1);
  const productId = (txn.product_id as string | null)
    ?? (await one<{ id: string }>(a.db, "SELECT id FROM platform_products WHERE key = 'trackoja'"))?.id ?? null;
  if (!productId) {
    throw fail(`Cannot record the entitlement for reference ${reference}: the transaction has no product and the trackoja product is not configured`);
  }
  // The plan the customer bought, when the payment says; else the closest name match
  let productPlan = txn.product_plan_id ? await one<Row>(a.db, 'SELECT * FROM product_plans WHERE id = ?', [txn.product_plan_id]) : null;
  if (!productPlan) {
    productPlan = await one<Row>(a.db, `SELECT * FROM product_plans WHERE product_id = ? AND (lower(key) = lower(?) OR lower(name) = lower(?))
      ORDER BY (lower(key) = lower(?)) DESC, is_default DESC, sort_order ASC, created_at ASC LIMIT 1`, [productId, plan.name, plan.name, plan.name]);
  }
  const isTest = mode !== 'live';
  const subId = uuid();
  const subQuery = '(SELECT id FROM subscriptions WHERE org_id = ?)';

  tx.sql(`UPDATE subscription_transactions SET verified_at = ?, settled_by = ?, gateway_reference = COALESCE(?, gateway_reference),
      provider_reference = COALESCE(?, provider_reference), verification_data = ?, paystack_data = COALESCE(?, paystack_data), failure_reason = NULL
    WHERE id = ? AND status = 'pending'`, now, settledBy, gatewayRef, gatewayRef, dataText ?? '{}', dataText, txn.id);
  tx.assertChanged(RACED);

  tx.sql(`UPDATE subscriptions SET plan_id = ?, status = 'active', trial_end = NULL, current_period_start = ?, current_period_end = ?,
      cancel_at_period_end = 0, ended_at = NULL WHERE org_id = ?`, plan.id, now, periodEnd, txn.org_id);
  tx.sql(`INSERT INTO subscriptions (id, org_id, plan_id, status, start_date, trial_end, current_period_start, current_period_end, cancel_at_period_end, metadata)
    SELECT ?, ?, ?, 'active', ?, NULL, ?, ?, 0, ? WHERE NOT EXISTS (SELECT 1 FROM subscriptions WHERE org_id = ?)`,
  subId, txn.org_id, plan.id, paidAt ?? now, paidAt ?? now, periodEnd,
  JSON.stringify({ created_by: 'activate_subscription', reason: 'organization had no subscriptions row when its payment was confirmed', reference: txn.reference }),
  txn.org_id);
  tx.sql("UPDATE organizations SET subscription_plan_id = ?, billing_status = 'active', trial_ends_at = NULL WHERE id = ?", plan.id, txn.org_id);
  // This fires the audit row and issues the invoice and receipt (0140_billing.sql)
  tx.sql(`UPDATE subscription_transactions SET status = 'success', subscription_id = ${subQuery}, paystack_data = ?, paid_at = ? WHERE id = ?`,
    txn.org_id, dataText, paidAt, txn.id);

  // The entitlement: metadata keys are set one by one, like jsonb ||
  const metaPairs: [string, string, unknown][] = [
    ['reference', '?', txn.reference], ['legacy_plan', '?', plan.name], ['billing_interval', '?', plan.billing_interval], ['billing_cycle', '?', cycle],
    ['payment_mode', '?', mode], ['is_test_data', 'json(?)', txn.is_test_data ? 'true' : 'false'], ['settled_by', '?', settledBy],
    ['subscription_id', subQuery, txn.org_id], ['activated_by', '?', 'activate_subscription'],
  ];
  const setList = metaPairs.map(([k, expr]) => `'$.${k}', ${expr}`).join(', ');
  const objList = metaPairs.map(([k, expr]) => `'${k}', ${expr}`).join(', ');
  const metaParams = metaPairs.map(([, , v]) => v);
  tx.sql(`INSERT INTO organization_products (org_id, product_id, plan_id, status, source, agreed_monthly_price, agreed_annual_price, agreed_user_limit,
      currency, trial_ends_at, activated_at, expires_at, cancelled_at, is_sandbox, metadata)
    VALUES (?, ?, ?, 'active', 'payment', ?, ?, ?, ?, NULL, ?, ?, NULL, ?, json_object(${objList}))
    ON CONFLICT (org_id, product_id) DO UPDATE SET plan_id = excluded.plan_id, status = 'active', source = 'payment',
      agreed_monthly_price = excluded.agreed_monthly_price, agreed_annual_price = excluded.agreed_annual_price,
      agreed_user_limit = excluded.agreed_user_limit, currency = excluded.currency, trial_ends_at = NULL, activated_at = ?,
      expires_at = excluded.expires_at, cancelled_at = NULL, is_sandbox = excluded.is_sandbox,
      metadata = json_set(organization_products.metadata, ${setList})`,
  txn.org_id, productId, productPlan?.id ?? null, productPlan?.monthly_price ?? null, productPlan?.annual_price ?? null, productPlan?.user_limit ?? null,
  (productPlan?.currency as string | undefined) ?? txn.currency ?? 'NGN', now, periodEnd, txn.is_sandbox ? 1 : 0, ...metaParams, now, ...metaParams);

  try { await tx.run(); } catch (err) { if (isRaced(err) && attempt < 3) return settleVerifiedPayment(a, args, attempt + 1); throw err; }
  const sub = await one<{ id: string }>(a.db, 'SELECT id FROM subscriptions WHERE org_id = ?', [txn.org_id]);
  return {
    settled: true, already_settled: false, refused: false, reason: null, subscription_id: sub?.id ?? null,
    status: 'success', payment_mode: mode, is_test_data: mode == null ? null : isTest,
  };
}

// ---------- registration ----------

/** Postgres granted these to the service role only */
function serviceOnly(name: string, handler: RpcHandler): RpcHandler {
  return async (a, args) => {
    // Forward-compatible: once Access carries a service flag, the Worker's
    // service caller is let through here too.
    if ((a as unknown as { service?: boolean }).service === true) return handler(a, args);
    throw new RpcError(`permission denied for function ${name}`, 403, '42501');
  };
}

/** The Paystack server calls, for a caller acting as the service role */
export const serviceRpcs: Record<string, RpcHandler> = {
  mark_subscription_transaction_failed: markSubscriptionTransactionFailed,
  record_payment_attempt: recordPaymentAttempt,
  settle_verified_payment: (a, args) => settleVerifiedPayment(a, args),
};

/**
 * Postgres granted these to signed-in users (and the service role) but not to
 * anonymous callers, who got "permission denied" before the body ran.
 */
function signedInOnly(name: string, handler: RpcHandler): RpcHandler {
  return async (a, args) => {
    if (!a.userId && (a as unknown as { service?: boolean }).service !== true) {
      throw new RpcError(`permission denied for function ${name}`, 401, '42501');
    }
    return handler(a, args);
  };
}

const signedIn: Record<string, RpcHandler> = {
  get_my_entitlement: getMyEntitlement,
  get_my_commercial_access: getMyCommercialAccess,
  get_my_billing_document: getMyBillingDocument,
  list_my_billing_documents: listMyBillingDocuments,
  get_checkout_preview: getCheckoutPreview,
  start_plan_version_checkout: startPlanVersionCheckout,
  start_product_trial: startProductTrial,
};

export const rpcs: Record<string, RpcHandler> = {
  // Open to anonymous callers too, as in Postgres
  get_billing_availability: (a) => getBillingAvailability(a),
  list_published_plan_versions: listPublishedPlanVersions,
  initiate_subscription_checkout: initiateSubscriptionCheckout,
  ...Object.fromEntries(Object.entries(signedIn).map(([name, h]) => [name, signedInOnly(name, h)])),
  ...Object.fromEntries(Object.entries(serviceRpcs).map(([name, h]) => [name, serviceOnly(name, h)])),
};
