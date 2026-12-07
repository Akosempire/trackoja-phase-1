// Tailoring jobs: create_tailoring_job, update_job_status, record_job_payment,
// schedule_fitting, list_tailoring_jobs, tailoring_job_summary.
// "Today" is the Lagos calendar day, as current_date was in Postgres.
import type { RpcHandler } from '../../data/rpc';
import type { D1Result } from '../../db';
import { Access, RpcError, Tx, all, fromDb, guardWrite, lagosDate, money, num, nowIso, one, uuid, type Args, type Row } from '../kit';
import { addDays, clockMs, dateArg, daysBetween, fail, given, intArg, pgTrim, timestampArg } from './common';

const PAYMENT_METHODS = ['cash', 'transfer', 'card', 'credit', 'other'];
const words = (status: string) => status.replaceAll('_', ' ');
const text = (v: unknown) => (v == null ? null : String(v));
const firstRow = (r: D1Result | undefined, table: string): Row => fromDb(table, { ...((r?.results ?? [])[0] as Row) });

/** Marker for "the job changed between our read and our write": read it again and retry */
const RACED = '__reports_job_raced__';

export const createTailoringJob: RpcHandler = async (a, args) => {
  const actor = a.userId;
  if (!actor) throw fail('Authentication required');
  const store = text(args.p_store_id);
  if (!(await a.can(store, 'job:create'))) throw fail('Permission denied: job:create required');
  const garment = text(args.p_garment_type);
  if (garment == null || pgTrim(garment).length === 0) throw fail('Say what is being made');

  // Defaults apply only when the argument was left out, as in Postgres
  const price = given(args, 'p_price') ? num(args, 'p_price') : 0;
  const deposit = given(args, 'p_deposit') ? num(args, 'p_deposit') : 0;
  if ((price != null && price < 0) || (deposit != null && deposit < 0)) throw fail('Price and deposit cannot be negative');
  if (price != null && deposit != null && deposit > price) throw fail('A deposit cannot be more than the agreed price');
  const fabric = given(args, 'p_fabric_supplied_by') ? text(args.p_fabric_supplied_by) : 'business';
  if (fabric != null && fabric !== 'business' && fabric !== 'client') throw fail('Fabric is either supplied by the business or the client');

  // A client must belong to this store, otherwise a job could name someone else's
  const customer = text(args.p_customer_id);
  if (customer != null && !(await one(a.db, 'SELECT 1 AS ok FROM customers WHERE id = ? AND store_id = ?', [customer, store]))) {
    throw fail('That client belongs to a different store');
  }

  await guardWrite(a);
  const id = uuid();
  const quantity = (given(args, 'p_quantity') ? intArg(args, 'p_quantity') : 1) ?? 1;
  const priceR = money(price ?? 0);
  const depositR = money(deposit ?? 0);
  const garmentT = pgTrim(garment);
  const measurements = args.p_measurements;
  const tx = new Tx(a.db, actor);
  // The next job number for the store; D1 runs one batch at a time, so two jobs
  // booked together still get different numbers (and UNIQUE (store_id, job_number) backs it up)
  tx.sql(`INSERT INTO tailoring_job_counters (store_id, next_number) VALUES (?, 2)
    ON CONFLICT (store_id) DO UPDATE SET next_number = tailoring_job_counters.next_number + 1`, store);
  tx.sql(`INSERT INTO tailoring_jobs (id, store_id, job_number, customer_id, customer_name, customer_phone, garment_type, quantity, design_notes,
      fabric_supplied_by, materials_notes, price, deposit, due_date, assigned_to, created_by)
    VALUES (?, ?, (SELECT next_number - 1 FROM tailoring_job_counters WHERE store_id = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
  id, store, store, customer, text(args.p_customer_name), text(args.p_customer_phone), garmentT, quantity, text(args.p_design_notes),
  fabric, text(args.p_materials_notes), priceR, depositR, dateArg(args.p_due_date, 'p_due_date'), text(args.p_assigned_to), actor);
  // Measurements are copied onto the job, so later edits to the client's own
  // measurements cannot change what this job was cut to
  let parsed: unknown = measurements;
  if (typeof parsed === 'string') { try { parsed = JSON.parse(parsed); } catch { throw new RpcError('invalid input syntax for type json', 400, '22P02'); } }
  if (parsed != null && typeof parsed === 'object' && !Array.isArray(parsed)) {
    tx.insert('tailoring_job_measurements', { job_id: id, measured_on: lagosDate(clockMs(a)), taken_by: actor, values: parsed, notes: text(args.p_measurement_notes) });
  }
  tx.insert('tailoring_job_status_history', { job_id: id, from_status: null, to_status: 'received', reason: 'Job created', changed_by: actor });
  // The deposit is a real payment, so the balance is worked out, never stored
  if (depositR > 0) tx.insert('tailoring_job_payments', { job_id: id, amount: depositR, method: 'cash', reference: 'Deposit at booking', received_by: actor });
  tx.sql(`INSERT INTO audit_logs (actor_id, store_id, action, resource_type, resource_id, status, details)
    VALUES (?, ?, 'TAILORING_JOB_CREATED', 'tailoring_job', ?, 'success',
      json_object('job_number', (SELECT job_number FROM tailoring_jobs WHERE id = ?), 'garment', ?, 'price', ?, 'deposit', ?))`,
  actor, store, id, id, garmentT, priceR, depositR);
  const results = await tx.run();
  return firstRow(results[1], 'tailoring_jobs');
};

export const updateJobStatus: RpcHandler = async (a, args) => {
  const jobId = text(args.p_job_id);
  const next = text(args.p_new_status);
  const reason = text(args.p_reason);
  // Postgres locked the job row; here the write only lands if the status is
  // still what we read, otherwise we read again and re-check
  for (let attempt = 0; ; attempt++) {
    const job = jobId == null ? null : await one<Row>(a.db, 'SELECT * FROM tailoring_jobs WHERE id = ?', [jobId]);
    if (!job) throw fail('Job not found');
    if (!(await a.can(String(job.store_id), 'job:update'))) throw fail('Permission denied: job:update required');
    const current = String(job.status);
    if (next != null && current === next) throw fail(`This job is already ${words(next)}`);
    const rule = await one<{ from_status: string; requires_reason: number }>(a.db, 'SELECT from_status, requires_reason FROM tailoring_job_transitions WHERE from_status = ? AND to_status = ?', [current, next]);
    // replace(NULL, ...) made the whole message NULL in Postgres; say what we can
    if (!rule) throw fail(`A job cannot go from ${words(current)} to ${next == null ? '' : words(next)}`);
    if (rule.requires_reason && (reason == null || pgTrim(reason).length < 3)) throw fail(`Moving a job back to ${words(String(next))} needs a reason`);

    await guardWrite(a);
    const now = nowIso(clockMs(a));
    const tx = new Tx(a.db, a.userId);
    tx.sql(`UPDATE tailoring_jobs SET status = ?, delivered_at = CASE WHEN ? = 'delivered' THEN ? ELSE delivered_at END, updated_at = ?
      WHERE id = ? AND status = ? RETURNING *`, next, next, now, now, jobId, current);
    tx.assertChanged(RACED);
    tx.insert('tailoring_job_status_history', { job_id: jobId, from_status: current, to_status: next, reason, changed_by: a.userId });
    tx.insert('audit_logs', {
      actor_id: a.userId, store_id: job.store_id, action: 'TAILORING_JOB_STATUS_CHANGED', resource_type: 'tailoring_job', resource_id: jobId, status: 'success',
      details: { from: current, to: next, reason },
    });
    try {
      const results = await tx.run();
      return firstRow(results[0], 'tailoring_jobs');
    } catch (err) {
      if (err instanceof RpcError && err.message === RACED && attempt < 3) continue;
      if (err instanceof RpcError && err.message === RACED) throw fail('This job was changed at the same time. Try again.');
      throw err;
    }
  }
};

export const recordJobPayment: RpcHandler = async (a, args) => {
  const jobId = text(args.p_job_id);
  const job = jobId == null ? null : await one<Row>(a.db, 'SELECT * FROM tailoring_jobs WHERE id = ?', [jobId]);
  if (!job) throw fail('Job not found');
  if (!(await a.can(String(job.store_id), 'job:create'))) throw fail('Permission denied: job:create required');
  const amount = num(args, 'p_amount');
  if (amount == null || amount <= 0) throw fail('A payment must be greater than zero');
  const method = given(args, 'p_method') ? text(args.p_method) : 'cash';
  if (method != null && !PAYMENT_METHODS.includes(method)) throw fail(`Unknown payment method: ${method}`);
  if (job.status === 'cancelled') throw fail('This job was cancelled');

  const paid = Number((await one<{ paid: number }>(a.db, 'SELECT COALESCE(SUM(amount), 0) AS paid FROM tailoring_job_payments WHERE job_id = ?', [jobId]))?.paid ?? 0);
  const price = Number(job.price);
  // Overpaying is refused rather than quietly creating a credit
  const overMessage = (p: number) => `That is more than the outstanding balance of ${money(price - p).toFixed(2)}`;
  if (paid + amount > price + 1e-9) throw fail(overMessage(paid));

  const tx = new Tx(a.db, a.userId);
  // Checked again at write time, so two payments taken together cannot overpay
  tx.assert(overMessage(paid), `COALESCE((SELECT SUM(amount) FROM tailoring_job_payments WHERE job_id = ?), 0) + ? <= (SELECT price FROM tailoring_jobs WHERE id = ?) + 0.000001`, jobId, money(amount), jobId);
  tx.assert('This job was cancelled', "(SELECT status FROM tailoring_jobs WHERE id = ?) <> 'cancelled'", jobId);
  tx.sql('INSERT INTO tailoring_job_payments (id, job_id, amount, method, reference, received_by) VALUES (?, ?, ?, ?, ?, ?) RETURNING *',
    uuid(), jobId, money(amount), method, text(args.p_reference), a.userId);
  const results = await tx.run();
  return firstRow(results[2], 'tailoring_job_payments');
};

export const scheduleFitting: RpcHandler = async (a, args) => {
  const jobId = text(args.p_job_id);
  const job = jobId == null ? null : await one<Row>(a.db, 'SELECT id, store_id FROM tailoring_jobs WHERE id = ?', [jobId]);
  if (!job) throw fail('Job not found');
  if (!(await a.can(String(job.store_id), 'job:update'))) throw fail('Permission denied: job:update required');
  const at = timestampArg(args.p_scheduled_at, 'p_scheduled_at');
  if (at == null) throw fail('A fitting needs a date and time');
  const tx = new Tx(a.db, a.userId);
  tx.sql('INSERT INTO tailoring_fittings (id, job_id, scheduled_at, notes, created_by) VALUES (?, ?, ?, ?, ?) RETURNING *', uuid(), jobId, at, text(args.p_notes), a.userId);
  const results = await tx.run();
  return firstRow(results[0], 'tailoring_fittings');
};

const OPEN = "j.status NOT IN ('delivered', 'cancelled')";
const PAID = '(SELECT COALESCE(SUM(p.amount), 0) FROM tailoring_job_payments p WHERE p.job_id = j.id)';

async function canView(a: Access, args: Args): Promise<string | null> {
  const store = text(args.p_store_id);
  if (!(await a.can(store, 'job:view'))) throw fail('Permission denied: job:view required');
  return store;
}

export const listTailoringJobs: RpcHandler = async (a, args) => {
  const store = await canView(a, args);
  const today = lagosDate(clockMs(a));
  const status = text(args.p_status);
  const within = intArg(args, 'p_due_within_days');
  // p_open_only defaults to true; NULL behaved the same (NOT NULL OR open = open only)
  const openOnly = args.p_open_only == null ? true : args.p_open_only === true || args.p_open_only === 'true' || args.p_open_only === 1;
  const limit = intArg(args, 'p_limit') ?? 100;
  const rows = await all<Row>(a.db, `SELECT j.id, j.job_number, j.garment_type, j.quantity, j.customer_id, j.customer_name, j.status, j.price,
      ${PAID} AS paid, j.due_date, j.assigned_to, u.email AS assigned_email,
      (SELECT MIN(f.scheduled_at) FROM tailoring_fittings f WHERE f.job_id = j.id AND f.completed_at IS NULL) AS next_fitting_at,
      j.created_at
    FROM tailoring_jobs j LEFT JOIN users u ON u.id = j.assigned_to
    WHERE j.store_id = ?
      AND (? IS NULL OR j.status = ?)
      AND (? = 0 OR ${OPEN})
      AND (? IS NULL OR (j.due_date IS NOT NULL AND j.due_date <= ?))
    ORDER BY j.due_date IS NULL, j.due_date, j.created_at
    LIMIT ?`, [store, status, status, openOnly ? 1 : 0, within, within == null ? null : addDays(today, within), limit]);
  return rows.map((r) => {
    const price = Number(r.price);
    const paid = Number(r.paid);
    const due = r.due_date == null ? null : String(r.due_date);
    return {
      id: r.id, job_number: Number(r.job_number), garment_type: r.garment_type, quantity: Number(r.quantity), customer_id: r.customer_id,
      customer_name: r.customer_name, status: r.status, price, paid, balance: money(price - paid), due_date: due,
      days_until_due: due == null ? null : daysBetween(today, due), assigned_to: r.assigned_to, assigned_email: r.assigned_email,
      next_fitting_at: r.next_fitting_at, created_at: r.created_at,
    };
  });
};

export const tailoringJobSummary: RpcHandler = async (a, args) => {
  const store = await canView(a, args);
  const nowMs = clockMs(a);
  const today = lagosDate(nowMs);
  const r = await one<Row>(a.db, `SELECT
      (SELECT COUNT(*) FROM tailoring_jobs j WHERE j.store_id = ?1 AND ${OPEN} AND j.due_date IS NOT NULL AND j.due_date BETWEEN ?2 AND ?3) AS jobs_due_soon,
      (SELECT COUNT(*) FROM tailoring_jobs j WHERE j.store_id = ?1 AND ${OPEN} AND j.due_date IS NOT NULL AND j.due_date < ?2) AS jobs_overdue,
      (SELECT COUNT(*) FROM tailoring_fittings f JOIN tailoring_jobs j ON j.id = f.job_id
        WHERE j.store_id = ?1 AND f.completed_at IS NULL AND f.scheduled_at BETWEEN ?4 AND ?5) AS upcoming_fittings,
      (SELECT COUNT(*) FROM tailoring_jobs j WHERE j.store_id = ?1 AND j.status = 'ready_for_pickup') AS awaiting_pickup,
      (SELECT COALESCE(SUM(j.price - ${PAID}), 0) FROM tailoring_jobs j WHERE j.store_id = ?1 AND ${OPEN}) AS outstanding_balances,
      (SELECT COUNT(*) FROM tailoring_jobs j WHERE j.store_id = ?1 AND ${OPEN}) AS open_jobs`,
  [store, today, addDays(today, 7), nowIso(nowMs), nowIso(nowMs + 7 * 86_400_000)]);
  return [{
    jobs_due_soon: Number(r?.jobs_due_soon ?? 0),
    jobs_overdue: Number(r?.jobs_overdue ?? 0),
    upcoming_fittings: Number(r?.upcoming_fittings ?? 0),
    awaiting_pickup: Number(r?.awaiting_pickup ?? 0),
    outstanding_balances: money(Number(r?.outstanding_balances ?? 0)),
    open_jobs: Number(r?.open_jobs ?? 0),
  }];
};
