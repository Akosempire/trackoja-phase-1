// Devices and their sessions and transactions (record_device_transaction,
// update_device_transaction_status, start_device_session, end_device_session),
// the default Moniepoint terminal, the platform's Moniepoint health numbers and
// the OPay webhook, rewritten from Postgres.
import { Access, Tx, guardWrite, json, lagosDate, lagosDayRange, nowIso, num, one, str, uuid, type Args, type Row } from '../kit';
import { RACED, fail, requireAuth, runUnlessRaced } from './common';

const TRANSACTION_TYPES = ['payment_request', 'payment_confirmation', 'refund', 'reconciliation', 'status_check'];
const FINAL_STATUSES = ['success', 'failed', 'cancelled'];

interface Device { id: string; store_id: string; status: string; type: string; provider: string | null; serial_number: string | null }

const readDevice = (a: Access, id: string | null) => (id ? one<Device>(a.db, 'SELECT * FROM devices WHERE id = ?', [id]) : Promise.resolve(null));
const readTransaction = (a: Access, id: string) => one<Row>(a.db, 'SELECT * FROM device_transactions WHERE id = ?', [id], 'device_transactions');
const readSession = (a: Access, id: string) => one<Row>(a.db, 'SELECT * FROM device_sessions WHERE id = ?', [id], 'device_sessions');

/** record_device_transaction: a payment request, confirmation, refund... sent through a device */
export async function recordDeviceTransaction(a: Access, args: Args): Promise<Row> {
  const uid = requireAuth(a);
  const device = await readDevice(a, str(args, 'p_device_id'));
  if (!device) throw fail('Device not found');
  if (!(await a.can(device.store_id, 'devices:view'))) throw fail('Permission denied: devices:view required');
  const type = str(args, 'p_transaction_type');
  if (!type || !TRANSACTION_TYPES.includes(type)) throw fail(`Invalid transaction type: ${type ?? ''}`);
  const sessionId = str(args, 'p_session_id');
  if (sessionId) {
    const session = await one<{ device_id: string }>(a.db, 'SELECT device_id FROM device_sessions WHERE id = ?', [sessionId]);
    if (!session || session.device_id !== device.id) throw fail('Session does not belong to this device');
  }
  const id = uuid();
  const tx = new Tx(a.db, uid);
  tx.insert('device_transactions', {
    id, device_id: device.id, store_id: device.store_id, session_id: sessionId, sale_id: str(args, 'p_sale_id'),
    sale_payment_id: str(args, 'p_sale_payment_id'), refund_id: str(args, 'p_refund_id'), transaction_type: type,
    amount: num(args, 'p_amount'), currency: str(args, 'p_currency') ?? 'NGN', external_ref: str(args, 'p_external_ref'),
    metadata: json(args, 'p_metadata', null) ?? {}, created_by: uid,
  });
  await tx.run();
  return (await readTransaction(a, id))!;
}

/** update_device_transaction_status: a pending transaction moves once to success, failed or cancelled */
export async function updateDeviceTransactionStatus(a: Access, args: Args): Promise<Row> {
  const uid = requireAuth(a);
  const status = str(args, 'p_status');
  if (!status || !FINAL_STATUSES.includes(status)) throw fail(`Invalid status: ${status ?? ''}`);
  const id = str(args, 'p_transaction_id');
  const t = id ? await readTransaction(a, id) : null;
  if (!t) throw fail('Device transaction not found');
  if (!(await a.can(String(t.store_id), 'devices:view'))) throw fail('Permission denied: devices:view required');
  const pending = 'Only pending transactions can be updated';
  if (t.status !== 'pending') throw fail(pending);
  const metadata = json<unknown>(args, 'p_metadata', null);
  const tx = new Tx(a.db, uid);
  tx.sql(`UPDATE device_transactions SET status = ?, external_ref = COALESCE(?, external_ref), metadata = COALESCE(?, metadata), completed_at = ?
    WHERE id = ? AND status = 'pending'`, status, str(args, 'p_external_ref'), metadata == null ? null : JSON.stringify(metadata), nowIso(), id);
  // someone else settled it between our read and our write
  tx.assertChanged(pending);
  await tx.run();
  return (await readTransaction(a, id!))!;
}

/** start_device_session: a 24-hour session for the signed-in person on a device */
export async function startDeviceSession(a: Access, args: Args): Promise<Row> {
  const uid = requireAuth(a);
  const device = await readDevice(a, str(args, 'p_device_id'));
  if (!device) throw fail('Device not found');
  if (!(await a.can(device.store_id, 'devices:view'))) throw fail('Permission denied: devices:view required');
  if (device.status === 'decommissioned') throw fail('Cannot start a session on a decommissioned device');
  // the device's last_seen_at is written too, which a read-only support session can't do
  await guardWrite(a);
  const id = uuid();
  const now = Date.now();
  const tx = new Tx(a.db, uid);
  tx.insert('device_sessions', { id, device_id: device.id, store_id: device.store_id, user_id: uid, started_at: nowIso(now), expires_at: nowIso(now + 86_400_000) });
  tx.sql('UPDATE devices SET last_seen_at = ? WHERE id = ?', nowIso(now), device.id);
  await tx.run();
  return (await readSession(a, id))!;
}

/** end_device_session: by the person who started it, or someone who manages devices */
export async function endDeviceSession(a: Access, args: Args): Promise<Row> {
  const uid = requireAuth(a);
  const id = str(args, 'p_session_id');
  const session = id ? await readSession(a, id) : null;
  if (!session) throw fail('Session not found');
  const notActive = 'Session is not active';
  if (session.status !== 'active') throw fail(notActive);
  if (session.user_id !== uid && !(await a.can(String(session.store_id), 'devices:manage'))) {
    throw fail('Permission denied: must be the session owner or hold devices:manage');
  }
  const tx = new Tx(a.db, uid);
  tx.sql("UPDATE device_sessions SET status = 'ended', ended_at = ? WHERE id = ? AND status = 'active'", nowIso(), id);
  tx.assertChanged(notActive);
  await tx.run();
  return (await readSession(a, id!))!;
}

/** set_default_moniepoint_terminal: the terminal a branch's POS checkout uses first */
export async function setDefaultMoniepointTerminal(a: Access, args: Args): Promise<Row> {
  const id = str(args, 'p_terminal_id');
  const t = await readDevice(a, id);
  const choose = 'Choose an active Moniepoint terminal';
  if (!t || t.type !== 'payment_terminal' || t.provider !== 'moniepoint' || t.status !== 'active') throw fail(choose);
  if (!a.userId || !(await a.can(t.store_id, 'devices:manage'))) throw fail('Permission denied: devices:manage required');
  await guardWrite(a);
  const tx = new Tx(a.db, a.userId);
  // still an active Moniepoint terminal when written (Postgres held a row lock)
  tx.assert(choose, "EXISTS (SELECT 1 FROM devices WHERE id = ? AND type = 'payment_terminal' AND provider = 'moniepoint' AND status = 'active')", t.id);
  tx.sql(`UPDATE devices SET is_default_payment_terminal = 0
    WHERE store_id = ? AND type = 'payment_terminal' AND provider = 'moniepoint' AND is_default_payment_terminal = 1 AND id <> ?`, t.store_id, t.id);
  tx.sql('UPDATE devices SET is_default_payment_terminal = 1 WHERE id = ?', t.id);
  await tx.run();
  return (await one<Row>(a.db, 'SELECT * FROM devices WHERE id = ?', [t.id], 'devices'))!;
}

/** platform_moniepoint_health: connection, payment and provider numbers for the platform's integrations page */
export async function platformMoniepointHealth(a: Access): Promise<Row> {
  if (!a.userId || !(await a.platformCan('platform:manage_integrations'))) throw fail('Platform integrations permission required');
  const today = lagosDayRange(lagosDate())[0];
  const dayAgo = nowIso(Date.now() - 86_400_000);
  const c = await one<Row>(a.db, `SELECT
      COUNT(CASE WHEN environment = 'live' AND status <> 'disconnected' THEN 1 END) AS live,
      COUNT(CASE WHEN environment = 'sandbox' AND status <> 'disconnected' THEN 1 END) AS sandbox,
      COUNT(CASE WHEN status = 'connected' THEN 1 END) AS verified,
      MAX(last_verified_at) AS last_verified
    FROM merchant_provider_connections WHERE provider = 'moniepoint'`);
  const p = await one<Row>(a.db, `SELECT
      COUNT(CASE WHEN environment = 'live' AND status IN ('sending', 'pending', 'unresolved') THEN 1 END) AS live_pending,
      COUNT(CASE WHEN environment = 'live' AND status = 'reconciliation_required' THEN 1 END) AS live_recon,
      COUNT(CASE WHEN environment = 'sandbox' AND status IN ('sending', 'pending', 'unresolved') THEN 1 END) AS sandbox_pending,
      COUNT(CASE WHEN environment = 'sandbox' AND status = 'reconciliation_required' THEN 1 END) AS sandbox_recon,
      COUNT(CASE WHEN environment = 'live' AND initiated_at >= ? THEN 1 END) AS live_today,
      COUNT(CASE WHEN environment = 'live' AND status = 'successful' AND initiated_at >= ? THEN 1 END) AS live_ok_today,
      COUNT(CASE WHEN environment = 'live' AND status = 'failed' AND initiated_at >= ? THEN 1 END) AS live_failed_today
    FROM merchant_payment_attempts WHERE provider = 'moniepoint'`, [today, today, today]);
  const d = await one<Row>(a.db, "SELECT COUNT(*) AS n FROM devices WHERE type = 'payment_terminal' AND provider = 'moniepoint' AND status = 'active'");
  const e = await one<Row>(a.db, `SELECT COUNT(CASE WHEN outcome = 'unavailable' THEN 1 END) AS unavailable, COUNT(CASE WHEN outcome = 'failed' THEN 1 END) AS rejected,
      AVG(latency_ms) AS latency FROM merchant_provider_events WHERE provider = 'moniepoint' AND created_at >= ?`, [dayAgo]);
  const n = (v: unknown) => Number(v ?? 0);
  return {
    liveConnections: n(c?.live), sandboxConnections: n(c?.sandbox), verifiedConnections: n(c?.verified), lastVerifiedAt: c?.last_verified ?? null,
    livePending: n(p?.live_pending), liveNeedsReconciliation: n(p?.live_recon), sandboxPending: n(p?.sandbox_pending), sandboxNeedsReconciliation: n(p?.sandbox_recon),
    liveTransactionsToday: n(p?.live_today), liveSuccessfulToday: n(p?.live_ok_today), liveFailedToday: n(p?.live_failed_today),
    activeTerminals: n(d?.n),
    providerUnavailable24h: n(e?.unavailable), providerRejected24h: n(e?.rejected),
    // ROUND(AVG(...)): half away from zero; null when there were no events
    averageLatencyMs24h: e?.latency == null ? null : Math.round(Number(e.latency)),
  };
}

/**
 * handle_opay_webhook (server only): OPay's answer for a payment request. A
 * repeat delivery for a transaction already settled changes nothing.
 */
export async function handleOpayWebhook(a: Access, args: Args): Promise<Row> {
  const status = str(args, 'p_status');
  if (!status || !FINAL_STATUSES.includes(status)) throw fail(`Invalid status: ${status ?? ''}`);
  const ref = str(args, 'p_external_ref');
  const find = () => one<Row>(a.db, 'SELECT * FROM device_transactions WHERE external_ref = ? ORDER BY created_at LIMIT 1', [ref], 'device_transactions');
  const t = ref == null ? null : await find();
  if (!t) throw fail(`Device transaction not found for reference: ${ref ?? ''}`);
  if (t.status !== 'pending') return t;
  const payload = json<unknown>(args, 'p_payload', null) ?? {};
  const now = nowIso();
  const tx = new Tx(a.db, a.userId);
  tx.sql(`UPDATE device_transactions SET status = ?, metadata = json_set(COALESCE(metadata, '{}'), '$.opay_webhook', json(?)), completed_at = ?
    WHERE id = ? AND status = 'pending'`, status, JSON.stringify(payload), now, t.id);
  tx.assertChanged(RACED);
  if (t.sale_payment_id && (status === 'success' || status === 'failed')) {
    tx.sql('UPDATE sale_payments SET verification_status = ?, verified_at = ? WHERE id = ?', status === 'success' ? 'verified' : 'rejected', now, t.sale_payment_id);
  }
  // a second delivery got there first: answer with what it saved
  await runUnlessRaced(tx);
  return (await readTransaction(a, String(t.id)))!;
}
