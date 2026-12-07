// Payments and subscription changes on the platform dashboard:
// get_platform_commercial_transaction, list_platform_commercial_transactions,
// record_subscription_adjustment, list_subscription_adjustments, extend_product_trial.
import type { RpcHandler } from '../../data/rpc';
import { Tx, all, fromDb, guardWrite, one, uuid, type Row } from '../kit';
import {
  asBool, asNum, boolArg, fail, int, nowOf, parseJson, pgFmt, pgLength, pgTimestamp, pgTrim,
  requirePlatformPermission, text, timestamp, uuidArg,
} from './common';

// ---------- one transaction, everything the detail view shows ----------

const getPlatformCommercialTransaction: RpcHandler = async (a, args) => {
  await requirePlatformPermission(a, 'platform:view_payments');
  const reference = text(args, 'p_reference');
  const t = await one<Row>(a.db, 'SELECT * FROM subscription_transactions WHERE reference = ?', [reference]);
  if (!t) fail(`Transaction not found for reference ${pgFmt(reference)}`);
  const txn = t!;

  // The timeline, in the order Postgres appended it. An event that never
  // happened adds nothing rather than a blank entry.
  const timeline: Row[] = [{ at: txn.created_at, kind: 'checkout_opened', label: 'Checkout opened', source: 'subscription_transactions.created_at' }];
  if (txn.payment_mode != null) {
    timeline.push({ at: txn.updated_at, kind: 'initialized', label: `Initialized against the gateway in ${txn.payment_mode} mode`, source: 'subscription_transactions.payment_mode' });
  }
  if (txn.verified_at != null) {
    timeline.push({ at: txn.verified_at, kind: 'verified', label: `Settlement verified (${txn.settled_by ?? 'unknown path'})`, source: 'subscription_transactions.verified_at' });
  }
  if (txn.paid_at != null) {
    timeline.push({ at: txn.paid_at, kind: 'paid', label: 'Gateway recorded the payment', source: 'subscription_transactions.paid_at' });
  }
  if (txn.status === 'failed') {
    timeline.push({ at: txn.updated_at, kind: 'failed', label: txn.failure_reason ?? 'Payment failed', source: 'subscription_transactions.status' });
  } else if (txn.status === 'abandoned') {
    timeline.push({ at: txn.updated_at, kind: 'abandoned', label: txn.failure_reason ?? 'Checkout abandoned', source: 'subscription_transactions.status' });
  }
  for (const w of await all<Row>(a.db, 'SELECT received_at, event, outcome, signature_valid, detail FROM webhook_events WHERE reference = ? ORDER BY received_at', [reference])) {
    timeline.push({
      at: w.received_at, kind: 'webhook',
      label: `Webhook ${w.event ?? 'unknown event'}: ${w.outcome ?? ''}${w.signature_valid ? '' : ' (signature INVALID)'}`,
      source: 'webhook_events.received_at', detail: w.detail,
    });
  }
  for (const l of await all<Row>(a.db, 'SELECT created_at, action, resource_type FROM audit_logs WHERE resource_id = ? ORDER BY created_at', [txn.id])) {
    timeline.push({ at: l.created_at, kind: 'audit', label: l.action, source: 'audit_logs.created_at', detail: l.resource_type });
  }

  const org = await one<Row>(a.db, 'SELECT id, name, billing_email, is_sandbox, billing_status FROM organizations WHERE id = ?', [txn.org_id]);
  const product = txn.product_id == null ? null : await one<Row>(a.db, 'SELECT id, key, name FROM platform_products WHERE id = ?', [txn.product_id]);
  const plan = txn.plan_version_id == null ? null : await one<Row>(a.db, 'SELECT * FROM product_plan_versions WHERE id = ?', [txn.plan_version_id]);
  const legacy = txn.plan_id == null ? null : await one<Row>(a.db, 'SELECT name FROM subscription_plans WHERE id = ?', [txn.plan_id]);
  const invoice = await one<Row>(a.db, 'SELECT * FROM billing_invoices WHERE transaction_id = ?', [txn.id]);
  const lines = invoice ? await all<Row>(a.db, 'SELECT * FROM billing_invoice_lines WHERE invoice_id = ? ORDER BY line_type', [invoice.id]) : [];
  const receipt = await one<Row>(a.db, 'SELECT * FROM billing_receipts WHERE transaction_id = ?', [txn.id]);
  const effect = await one<Row>(a.db, `SELECT s.id, s.status, s.current_period_start, s.current_period_end, s.cancel_at_period_end,
      op.status AS op_status, op.activated_at, op.expires_at, op.plan_version_id
    FROM subscriptions s LEFT JOIN organization_products op ON op.org_id = s.org_id AND op.product_id = ?
    WHERE s.org_id = ?`, [txn.product_id, txn.org_id]);

  return {
    reference: txn.reference,
    status: txn.status,
    amountMinor: asNum(txn.amount_minor),
    recurringAmountMinor: asNum(txn.recurring_amount_minor),
    setupFeeAmountMinor: asNum(txn.setup_fee_amount_minor),
    amount: asNum(txn.amount),
    currency: txn.currency,
    billingCycle: txn.billing_cycle,
    paymentMode: txn.payment_mode,
    environment: txn.environment,
    isTestData: Boolean(asBool(txn.is_test_data)),
    failureReason: txn.failure_reason,
    createdAt: txn.created_at,
    paidAt: txn.paid_at,
    verifiedAt: txn.verified_at,
    settledBy: txn.settled_by,
    gatewayReference: txn.gateway_reference,
    providerReference: txn.provider_reference,
    verificationData: parseJson(txn.verification_data),
    business: org ? { id: org.id, name: org.name, billingEmail: org.billing_email, isSandbox: Boolean(asBool(org.is_sandbox)), billingStatus: org.billing_status } : null,
    product: product ? { id: product.id, key: product.key, name: product.name } : null,
    plan: plan ? {
      versionId: plan.id, planKey: plan.plan_key, displayName: plan.display_name, version: asNum(plan.version), billingCycle: plan.billing_cycle,
      amountMinor: asNum(plan.amount_minor), setupFeeMinor: asNum(plan.setup_fee_minor), currency: plan.currency, status: plan.status,
    } : null,
    legacyPlanName: legacy?.name ?? null,
    invoice: invoice ? {
      number: invoice.invoice_number, status: invoice.status, currency: invoice.currency,
      subtotalMinor: asNum(invoice.subtotal_minor), totalMinor: asNum(invoice.total_minor), billingEmail: invoice.billing_email,
      isTestData: Boolean(asBool(invoice.is_test_data)), issuedAt: invoice.issued_at, paidAt: invoice.paid_at,
      lines: lines.map((l) => ({ type: l.line_type, description: l.description, unitAmountMinor: asNum(l.unit_amount_minor), totalAmountMinor: asNum(l.total_amount_minor) })),
    } : null,
    receipt: receipt ? {
      number: receipt.receipt_number, amountMinor: asNum(receipt.amount_minor), currency: receipt.currency, paymentMode: receipt.payment_mode,
      providerReference: receipt.provider_reference, isTestData: Boolean(asBool(receipt.is_test_data)), paidAt: receipt.paid_at,
    } : null,
    subscriptionEffect: effect ? {
      subscriptionId: effect.id, status: effect.status, currentPeriodStart: effect.current_period_start, currentPeriodEnd: effect.current_period_end,
      cancelAtPeriodEnd: asBool(effect.cancel_at_period_end), entitlementStatus: effect.op_status, entitlementActivatedAt: effect.activated_at,
      entitlementExpiresAt: effect.expires_at, entitlementPlanVersionId: effect.plan_version_id,
    } : null,
    timeline,
    // No authorised refund flow exists for a platform subscription; said so plainly
    refund: {
      state: 'not_implemented',
      reason: 'No authorised refund flow exists for a platform subscription. Refunding a charge requires a decision '
        + 'about the entitlement as well as the money, and neither has an implementation or a permission model '
        + 'yet. Refunds are performed in the Paystack dashboard, outside this system, and nothing here records '
        + 'them.',
      refundable: false,
    },
  };
};

const listPlatformCommercialTransactions: RpcHandler = async (a, args) => {
  await requirePlatformPermission(a, 'platform:view_payments');
  const limit = Math.min(Math.max(int(args, 'p_limit', 100) ?? 100, 1), 500);
  const status = text(args, 'p_status');
  const mode = text(args, 'p_payment_mode');
  const env = text(args, 'p_environment');
  const orgId = uuidArg(args, 'p_org_id');
  const rawSearch = text(args, 'p_search');
  const search = rawSearch == null || pgTrim(rawSearch) === '' ? null : pgTrim(rawSearch);
  const from = timestamp(args, 'p_from');
  const to = timestamp(args, 'p_to');
  const testOnly = boolArg(args, 'p_test_only', null);
  const all_ = (v: string | null) => v == null || v === '' || v === 'all';

  const where: string[] = [];
  const params: unknown[] = [];
  if (!all_(status)) { where.push('t.status = ?'); params.push(status); }
  if (!all_(mode)) { where.push("COALESCE(t.payment_mode, 'uninitialized') = ?"); params.push(mode); }
  if (!all_(env)) { where.push("COALESCE(t.environment, 'unknown') = ?"); params.push(env); }
  if (orgId != null) { where.push('t.org_id = ?'); params.push(orgId); }
  if (from != null) { where.push('t.created_at >= ?'); params.push(from); }
  if (to != null) { where.push('t.created_at <= ?'); params.push(to); }
  if (testOnly != null) { where.push('COALESCE(t.is_test_data, 0) = ?'); params.push(testOnly ? 1 : 0); }
  if (search != null) {
    const cols = ['t.reference', 'o.name', 'pr.name', 'v.display_name', 'lp.name', 'i.invoice_number', 'r.receipt_number', 't.gateway_reference', 't.provider_reference'];
    where.push(`(${cols.map((c) => `${c} LIKE '%' || ? || '%'`).join(' OR ')})`);
    params.push(...cols.map(() => search));
  }

  const rows = await all<Row>(a.db, `SELECT t.reference, t.org_id, o.name AS business_name, COALESCE(o.is_sandbox, 0) AS business_is_sandbox,
      COALESCE(pr.name, 'TrackOja') AS product_name, COALESCE(v.display_name, lp.name) AS plan_name, v.plan_key, v.version AS plan_version,
      t.plan_version_id, t.billing_cycle, t.amount_minor, t.currency, t.status, t.payment_mode, t.environment,
      COALESCE(t.is_test_data, 0) AS is_test_data, t.failure_reason, t.created_at, t.paid_at, t.verified_at, t.settled_by,
      t.gateway_reference, t.provider_reference, i.invoice_number, r.receipt_number, s.status AS subscription_status,
      op.status AS entitlement_status, op.expires_at AS entitlement_expires_at,
      (SELECT count(*) FROM audit_logs al WHERE al.resource_id = t.id) AS audit_event_count,
      (SELECT count(*) FROM webhook_events w WHERE w.reference = t.reference) AS webhook_event_count
    FROM subscription_transactions t
    JOIN organizations o ON o.id = t.org_id
    LEFT JOIN platform_products pr ON pr.id = t.product_id
    LEFT JOIN product_plan_versions v ON v.id = t.plan_version_id
    LEFT JOIN subscription_plans lp ON lp.id = t.plan_id
    LEFT JOIN billing_invoices i ON i.transaction_id = t.id
    LEFT JOIN billing_receipts r ON r.transaction_id = t.id
    LEFT JOIN subscriptions s ON s.org_id = t.org_id
    LEFT JOIN organization_products op ON op.org_id = t.org_id AND op.product_id = t.product_id
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY t.created_at DESC
    LIMIT ?`, [...params, limit]);
  return rows.map((r) => ({
    ...r,
    business_is_sandbox: Boolean(asBool(r.business_is_sandbox)), is_test_data: Boolean(asBool(r.is_test_data)),
    plan_version: asNum(r.plan_version), amount_minor: asNum(r.amount_minor),
    audit_event_count: Number(r.audit_event_count), webhook_event_count: Number(r.webhook_event_count),
  }));
};

// ---------- subscription adjustments ----------

const ADJUSTMENT_TYPES = ['extend_expiry', 'shorten_expiry', 'change_plan', 'upgrade', 'downgrade', 'suspend', 'reinstate', 'cancel',
  'reactivate', 'manual_activation', 'manual_price', 'seat_change'];

/** The entitlement as the audit trail records it, before and after (from the row in SQL) */
const SNAPSHOT_SQL = `json_object('status', op.status, 'plan_id', op.plan_id,
  'plan_key', (SELECT p.key FROM product_plans p WHERE p.id = op.plan_id), 'expires_at', op.expires_at,
  'agreed_user_limit', op.agreed_user_limit, 'agreed_monthly_price', op.agreed_monthly_price,
  'agreed_annual_price', op.agreed_annual_price, 'source', op.source)`;

const recordSubscriptionAdjustment: RpcHandler = async (a, args) => {
  const actor = await requirePlatformPermission(a, 'platform:manage_payments');
  const rawType = text(args, 'p_adjustment_type');
  const type = pgTrim(rawType ?? '').toLowerCase();
  const reason = pgTrim(text(args, 'p_reason') ?? '');
  const planKey = pgTrim(text(args, 'p_new_plan_key') ?? '') || null;
  const rawProductKey = text(args, 'p_product_key');
  const productKey = pgTrim(rawProductKey ?? '') || null;
  const orgId = uuidArg(args, 'p_org_id');
  const newExpires = timestamp(args, 'p_new_expires_at');
  const newLimit = int(args, 'p_new_user_limit');
  const now = nowOf(a);

  if (orgId == null) fail('A business is required');
  if (pgLength(reason) < 5) fail('A reason of at least 5 characters is required for every subscription adjustment');
  if (!ADJUSTMENT_TYPES.includes(type)) fail(`Unsupported adjustment type: ${pgFmt(rawType)}`);
  const org = await one<Row>(a.db, 'SELECT id, is_sandbox FROM organizations WHERE id = ?', [orgId]);
  if (!org) fail(`Unknown business: ${orgId}`);
  const isSandbox = Boolean(asBool(org!.is_sandbox));

  // the entitlement this adjustment applies to
  let product: Row | null;
  let ent: Row | null;
  if (productKey != null) {
    product = await one<Row>(a.db, 'SELECT * FROM platform_products WHERE key = ?', [productKey]);
    if (!product) fail(`Unknown product: ${rawProductKey}`);
    ent = await one<Row>(a.db, 'SELECT * FROM organization_products WHERE org_id = ? AND product_id = ?', [orgId, product!.id]);
  } else {
    const count = Number((await one<{ n: number }>(a.db, 'SELECT count(*) AS n FROM organization_products WHERE org_id = ?', [orgId]))!.n);
    if (count === 0) fail('This business has no product subscription yet; supply a product key to record a manual activation');
    if (count > 1) fail('This business subscribes to more than one product; a product key is required');
    ent = await one<Row>(a.db, 'SELECT * FROM organization_products WHERE org_id = ?', [orgId]);
    product = await one<Row>(a.db, 'SELECT * FROM platform_products WHERE id = ?', [ent!.product_id]);
  }
  const productId = String(product!.id);
  const productKeyOf = String(product!.key);
  let created = false;
  if (!ent) {
    if (type === 'manual_activation' || type === 'reactivate') created = true;
    else fail(`This business has no subscription to ${productKeyOf} to adjust`);
  }

  // the requested plan must belong to the entitlement's own product
  let plan: Row | null = null;
  if (planKey != null) {
    plan = await one<Row>(a.db, 'SELECT * FROM product_plans WHERE product_id = ? AND key = ?', [productId, planKey]);
    if (!plan) {
      if (await one(a.db, 'SELECT 1 AS ok FROM product_plans WHERE key = ?', [planKey])) {
        fail(`Plan ${planKey} belongs to a different product and cannot be applied to ${productKeyOf}`);
      }
      fail(`Unknown plan ${planKey} for product ${productKeyOf}`);
    }
  }
  if (['change_plan', 'upgrade', 'downgrade'].includes(type) && !plan) fail(`A new plan key is required for a ${type} adjustment`);
  if ((type === 'extend_expiry' || type === 'shorten_expiry') && newExpires == null) fail(`A new expiry date is required for a ${type} adjustment`);
  if (type === 'manual_activation' && newExpires == null) fail('An expiry date is required for a manual activation');
  if (type === 'seat_change' && (newLimit == null || newLimit === 0 || newLimit < -1)) {
    fail('A seat limit of -1 (unlimited) or a positive number is required for a seat change');
  }
  if (type === 'manual_price' && !plan && newLimit == null) fail('A plan key or a seat limit is required to record a manual price change');
  const REACTIVATE_EXPIRED = 'A new expiry date is required to reactivate an expired subscription';
  if (type === 'reactivate' && !created && newExpires == null && ent!.expires_at != null && String(ent!.expires_at) <= now) fail(REACTIVATE_EXPIRED);
  if (type === 'extend_expiry' && ent!.expires_at != null && newExpires! <= String(ent!.expires_at)) {
    fail(`The new expiry (${pgTimestamp(newExpires)}) must be later than the current expiry (${pgTimestamp(String(ent!.expires_at))})`);
  }

  const entId = created ? uuid() : String(ent!.id);
  const adjId = uuid();
  const p = plan;
  const tx = new Tx(a.db, actor);

  if (created) {
    // manual activation of a product the business has never held
    tx.insert('organization_products', {
      id: entId, org_id: orgId, product_id: productId, plan_id: p?.id ?? null, status: 'active', source: 'manual',
      agreed_monthly_price: p?.monthly_price ?? null, agreed_annual_price: p?.annual_price ?? null,
      agreed_user_limit: newLimit ?? p?.user_limit ?? null, currency: p?.currency ?? 'NGN',
      activated_at: now, expires_at: newExpires, is_sandbox: isSandbox,
      metadata: { recorded_by_adjustment_type: type, reason },
    });
  }
  // the entitlement exactly as it was, read inside the batch
  tx.sql(`INSERT INTO subscription_adjustments (id, org_id, organization_product_id, product_id, adjustment_type, previous_values, reason, performed_by, is_sandbox)
    SELECT ?, ?, op.id, op.product_id, ?, ${created ? `'{"existed":false}'` : SNAPSHOT_SQL}, ?, ?, ? FROM organization_products op WHERE op.id = ?`,
  adjId, orgId, type, reason, actor, isSandbox ? 1 : 0, entId);
  tx.assertChanged(`This business has no subscription to ${productKeyOf} to adjust`);

  if (!created) {
    const pid = p?.id ?? null, pm = p?.monthly_price ?? null, pa = p?.annual_price ?? null, pu = p?.user_limit ?? null, pc = p?.currency ?? null;
    switch (type) {
      case 'extend_expiry':
        // still later than the current expiry when the batch runs
        tx.sql(`UPDATE organization_products SET expires_at = ?, status = CASE WHEN status = 'expired' THEN 'active' ELSE status END
          WHERE id = ? AND (expires_at IS NULL OR ? > expires_at)`, newExpires, entId, newExpires);
        tx.assertChanged(`The new expiry (${pgTimestamp(newExpires)}) must be later than the current expiry (${pgTimestamp(ent!.expires_at == null ? null : String(ent!.expires_at))})`);
        break;
      case 'shorten_expiry':
        tx.sql(`UPDATE organization_products SET expires_at = ?, status = CASE WHEN ? <= ? AND status = 'active' THEN 'expired' ELSE status END WHERE id = ?`,
          newExpires, newExpires, now, entId);
        break;
      case 'change_plan': case 'upgrade': case 'downgrade':
        // the agreed deal follows the new plan so seat and price enforcement match it
        tx.sql(`UPDATE organization_products SET plan_id = ?, agreed_monthly_price = COALESCE(?, agreed_monthly_price),
            agreed_annual_price = COALESCE(?, agreed_annual_price), agreed_user_limit = COALESCE(?, ?, agreed_user_limit), currency = ?,
            status = CASE WHEN status IN ('pending', 'expired') THEN 'active' ELSE status END,
            activated_at = COALESCE(activated_at, ?), expires_at = COALESCE(?, expires_at)
          WHERE id = ?`, pid, pm, pa, newLimit, pu, pc, now, newExpires, entId);
        break;
      case 'manual_price':
        tx.sql(`UPDATE organization_products SET plan_id = COALESCE(?, plan_id),
            agreed_monthly_price = CASE WHEN ? IS NOT NULL THEN ? ELSE agreed_monthly_price END,
            agreed_annual_price = CASE WHEN ? IS NOT NULL THEN ? ELSE agreed_annual_price END,
            agreed_user_limit = COALESCE(?, ?, agreed_user_limit), currency = COALESCE(?, currency), expires_at = COALESCE(?, expires_at)
          WHERE id = ?`, pid, pid, pm, pid, pa, newLimit, pu, pc, newExpires, entId);
        break;
      case 'seat_change':
        tx.sql('UPDATE organization_products SET agreed_user_limit = ? WHERE id = ?', newLimit, entId);
        break;
      case 'suspend':
        tx.sql("UPDATE organization_products SET status = 'suspended' WHERE id = ?", entId);
        break;
      case 'reinstate':
        tx.sql("UPDATE organization_products SET status = 'active', cancelled_at = NULL WHERE id = ?", entId);
        break;
      case 'cancel':
        tx.sql("UPDATE organization_products SET status = 'cancelled', cancelled_at = ? WHERE id = ?", now, entId);
        break;
      case 'reactivate':
        // an expired subscription still needs a new expiry when the batch runs
        tx.sql(`UPDATE organization_products SET status = 'active', cancelled_at = NULL, activated_at = COALESCE(activated_at, ?),
            expires_at = COALESCE(?, expires_at), plan_id = COALESCE(?, plan_id), agreed_monthly_price = COALESCE(?, agreed_monthly_price),
            agreed_annual_price = COALESCE(?, agreed_annual_price), agreed_user_limit = COALESCE(?, ?, agreed_user_limit), currency = COALESCE(?, currency)
          WHERE id = ? AND NOT (? IS NULL AND expires_at IS NOT NULL AND expires_at <= ?)`,
        now, newExpires, pid, pm, pa, newLimit, pu, pc, entId, newExpires, now);
        tx.assertChanged(REACTIVATE_EXPIRED);
        break;
      case 'manual_activation':
        tx.sql(`UPDATE organization_products SET status = 'active', source = 'manual', cancelled_at = NULL, activated_at = ?, expires_at = ?,
            plan_id = COALESCE(?, plan_id), agreed_monthly_price = COALESCE(?, agreed_monthly_price), agreed_annual_price = COALESCE(?, agreed_annual_price),
            agreed_user_limit = COALESCE(?, ?, agreed_user_limit), currency = COALESCE(?, currency), is_sandbox = ?
          WHERE id = ?`, now, newExpires, pid, pm, pa, newLimit, pu, pc, isSandbox ? 1 : 0, entId);
        break;
      default:
        break;
    }
  }
  tx.sql(`UPDATE subscription_adjustments SET new_values = (SELECT ${SNAPSHOT_SQL} FROM organization_products op WHERE op.id = ?) WHERE id = ?`, entId, adjId);

  // the same change on the support timeline, so an operator sees why pricing or access moved
  const noteType = type === 'manual_activation' ? 'manual_activation'
    : type === 'suspend' ? 'suspension'
      : type === 'reinstate' || type === 'reactivate' ? 'reinstatement'
        : type === 'cancel' ? 'support_action' : 'pricing_change';
  tx.insert('platform_support_notes', {
    org_id: orgId, product_id: productId, admin_user_id: actor, note_type: noteType,
    body: `Subscription adjustment (${type}): ${reason}`, is_sandbox: isSandbox,
    metadata: { subscription_adjustment_id: adjId, adjustment_type: type },
  });
  tx.sql(`INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_id, resource_name, changes, details)
    SELECT ?, ?, NULL, 'SUBSCRIPTION_ADJUSTED', 'organization_product', ?, ?,
      json_object('previous', json(previous_values), 'new', json(new_values)),
      json_object('adjustment_id', id, 'adjustment_type', ?, 'reason', ?, 'is_sandbox', json(?))
    FROM subscription_adjustments WHERE id = ?`, actor, orgId, entId, productKeyOf, type, reason, isSandbox ? 'true' : 'false', adjId);
  await tx.run();
  return one(a.db, 'SELECT * FROM subscription_adjustments WHERE id = ?', [adjId], 'subscription_adjustments');
};

const listSubscriptionAdjustments: RpcHandler = async (a, args) => {
  await requirePlatformPermission(a, 'platform:manage_payments');
  const limit = Math.min(Math.max(int(args, 'p_limit', 100) ?? 100, 1), 1000);
  const orgId = uuidArg(args, 'p_org_id');
  const rows = await all<Row>(a.db, `SELECT sa.id, sa.org_id, o.name AS org_name, sa.adjustment_type, sa.reason, sa.previous_values, sa.new_values,
      u.email AS performed_by_email, sa.is_sandbox, sa.created_at
    FROM subscription_adjustments sa LEFT JOIN organizations o ON o.id = sa.org_id LEFT JOIN users u ON u.id = sa.performed_by
    WHERE ? IS NULL OR sa.org_id = ?
    ORDER BY sa.created_at DESC, sa.rowid DESC LIMIT ?`, [orgId, orgId, limit]);
  return rows.map((r) => fromDb('subscription_adjustments', r));
};

// ---------- trials ----------

const TRIAL_ONLY = 'Only a trial can be extended';

const extendProductTrial: RpcHandler = async (a, args) => {
  const actor = await requirePlatformPermission(a, 'platform:manage_payments');
  const days = int(args, 'p_days');
  const reason = text(args, 'p_reason');
  if (days == null || days < 1 || days > 365 || pgLength(pgTrim(reason ?? '')) < 10) {
    fail('Provide 1–365 days and a reason of at least 10 characters');
  }
  const entId = uuidArg(args, 'p_entitlement_id');
  const ent = await one<Row>(a.db, 'SELECT * FROM organization_products WHERE id = ?', [entId]);
  if (!ent || ent.source !== 'trial' || ent.trial_started_at == null || !['trialing', 'expired'].includes(String(ent.status))) fail(TRIAL_ONLY);
  const isTrackoja = Boolean(await one(a.db, "SELECT 1 AS ok FROM platform_products WHERE id = ? AND key = 'trackoja'", [ent!.product_id]));
  const now = nowOf(a);
  if (isTrackoja && (await one(a.db, "SELECT 1 AS ok FROM organizations WHERE id = ? AND billing_status = 'trial'", [ent!.org_id]))) await guardWrite(a);

  // the new end: the later of now and the current end, plus the days (worked out in the batch)
  const end = `strftime('%Y-%m-%dT%H:%M:%fZ', max(?, COALESCE(trial_ends_at, ?)), ?)`;
  const modifier = `+${days} days`;
  const tx = new Tx(a.db, actor);
  tx.sql(`UPDATE organization_products SET status = 'trialing', trial_ends_at = ${end}, expires_at = ${end}
    WHERE id = ? AND source = 'trial' AND trial_started_at IS NOT NULL AND status IN ('trialing', 'expired')`,
  now, now, modifier, now, now, modifier, entId);
  tx.assertChanged(TRIAL_ONLY);
  const newEnd = '(SELECT trial_ends_at FROM organization_products WHERE id = ?)';
  if (isTrackoja) {
    tx.sql(`UPDATE organizations SET trial_ends_at = ${newEnd} WHERE id = ? AND billing_status = 'trial'`, entId, ent!.org_id);
    tx.sql(`UPDATE subscriptions SET trial_end = ${newEnd}, current_period_end = ${newEnd} WHERE org_id = ? AND status = 'trialing'`, entId, entId, ent!.org_id);
  }
  tx.sql(`INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_id, resource_name, changes, details)
    VALUES (?, ?, NULL, 'PRODUCT_TRIAL_EXTENDED', 'organization_product', ?, NULL, json_object('previous_end', ?, 'new_end', ${newEnd}), json_object('reason', ?))`,
  actor, ent!.org_id, entId, ent!.trial_ends_at ?? null, entId, pgTrim(reason!));
  await tx.run();
  return null;
};

export const paymentRpcs: Record<string, RpcHandler> = {
  get_platform_commercial_transaction: getPlatformCommercialTransaction,
  list_platform_commercial_transactions: listPlatformCommercialTransactions,
  record_subscription_adjustment: recordSubscriptionAdjustment,
  list_subscription_adjustments: listSubscriptionAdjustments,
  extend_product_trial: extendProductTrial,
};
