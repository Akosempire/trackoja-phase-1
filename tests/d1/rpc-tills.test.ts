// Till sessions on D1: till_open, till_close, till_current, till_history,
// till_report, till_cash_move and till_set_required. Cases from
// supabase/tests/till.test.mjs; sales, voids and refunds go through the
// selling calls, so the till numbers add up what create_sale recorded.
import { describe, expect, it } from 'vitest';
import { makeWorld, type World } from './fixtures';
import { Tx } from '../../workers/api/src/rpc/kit';

type R = Record<string, any>;
const cash = (amount: number) => [{ method: 'cash', amount, verificationStatus: 'verified' }];

/** D1 runs one batch at a time; the test shim needs the same for calls sent together */
function serializeBatches(w: World) {
  const batch = w.db.batch.bind(w.db);
  let chain: Promise<unknown> = Promise.resolve();
  w.db.batch = ((list: Parameters<typeof batch>[0]) => {
    const next = chain.then(() => batch(list));
    chain = next.catch(() => undefined);
    return next;
  }) as typeof batch;
}

function setup() {
  const w = makeWorld();
  serializeBatches(w);
  const biz = w.business('Till Shop', 'Ada');
  const cashier = w.staff(biz.store, 'cashier', 'Bayo');
  const manager = w.staff(biz.store, 'manager', 'Kemi');
  const outsider = w.business('Other Shop', 'Chi').owner;
  const milk = w.product(biz.store, biz.owner, { name: 'Peak Milk', price: 3200, stock: 1000 });
  const sell = (who: string, items: unknown[], payments: unknown[]) =>
    w.rpc<{ id: string; till_session_id: string | null; cashier_id: string | null }>(who, 'create_sale', { p_store_id: biz.store, p_items: items, p_payments: payments });
  return { w, ...biz, cashier, manager, outsider, milk, sell };
}

describe('till_set_required', () => {
  it('with it on, selling needs an open till; with it off, selling without one works', async () => {
    const t = setup();
    await t.w.rpc(t.owner, 'till_set_required', { p_store_id: t.store, p_required: true });
    expect(t.w.get<R>('SELECT require_open_till FROM store_settings WHERE store_id = ?', t.store).require_open_till).toBe(1);
    await expect(t.sell(t.owner, [{ productId: t.milk, quantity: 1 }], cash(3200))).rejects.toThrow(/Open the till/);
    await t.w.rpc(t.owner, 'till_set_required', { p_store_id: t.store, p_required: false });
    const s = await t.sell(t.owner, [{ productId: t.milk, quantity: 1 }], cash(3200));
    const row = t.w.get<R>('SELECT till_session_id, cashier_id FROM sales WHERE id = ?', s.id);
    expect(row.till_session_id).toBeNull();
    expect(row.cashier_id).toBe(t.owner);
  });

  it('only managers can switch it; null means off; it adds settings when the branch has none', async () => {
    const t = setup();
    await expect(t.w.rpc(t.cashier, 'till_set_required', { p_store_id: t.store, p_required: true })).rejects.toThrow('Only a manager can change this');
    await expect(t.w.rpc(t.outsider, 'till_set_required', { p_store_id: t.store, p_required: true })).rejects.toThrow('Only a manager can change this');
    await expect(t.w.rpc(null, 'till_set_required', { p_store_id: t.store, p_required: true })).rejects.toThrow('Only a manager can change this');
    expect(await t.w.rpc(t.manager, 'till_set_required', { p_store_id: t.store, p_required: true })).toBeNull();
    await expect(t.sell(t.cashier, [{ productId: t.milk, quantity: 1 }], cash(3200))).rejects.toThrow(/Open the till/);
    await t.w.rpc(t.manager, 'till_set_required', { p_store_id: t.store, p_required: null });
    expect(t.w.get<R>('SELECT require_open_till FROM store_settings WHERE store_id = ?', t.store).require_open_till).toBe(0);
    t.w.run('DELETE FROM store_settings WHERE store_id = ?', t.store);
    await t.w.rpc(t.owner, 'till_set_required', { p_store_id: t.store, p_required: true });
    expect(t.w.get<R>('SELECT require_open_till FROM store_settings WHERE store_id = ?', t.store).require_open_till).toBe(1);
  });
});

describe('till_open', () => {
  it('opens with a float, names the person and writes an audit row', async () => {
    const t = setup();
    const n = await t.w.rpc<R>(t.cashier, 'till_open', { p_store_id: t.store, p_opening_float: 5000.456 });
    expect(n).toMatchObject({
      store_id: t.store, status: 'open', closed_at: null, opened_by: 'Bayo', closed_by: null, opening_float: 5000.46,
      sales_count: 0, sales_total: 0, discounts: 0, tax: 0, by_method: {}, cash_taken: 0, change_given: 0,
      voids_count: 0, voids_total: 0, refunds_count: 0, refunds_total: 0, refunds_cash: 0, cash_in: 0, cash_out: 0,
      movements: [], cashiers: [], expected_cash: 5000.46, counted_cash: null, difference: null, notes: null,
    });
    expect(typeof n.session_id).toBe('string');
    expect(typeof n.opened_at).toBe('string');
    const audit = t.w.get<R>("SELECT * FROM audit_logs WHERE action = 'TILL_OPENED'");
    expect(audit).toMatchObject({ actor_id: t.cashier, store_id: t.store, resource_type: 'till_session', resource_id: n.session_id });
    expect(JSON.parse(audit.details)).toEqual({ opening_float: 5000.456 });
  });

  it('refuses a second open till, a bad float, strangers and signed-out callers', async () => {
    const t = setup();
    await expect(t.w.rpc(null, 'till_open', { p_store_id: t.store, p_opening_float: 0 })).rejects.toThrow('Authentication required');
    await expect(t.w.rpc(t.outsider, 'till_open', { p_store_id: t.store, p_opening_float: 0 })).rejects.toThrow('You do not have permission to use the till in this branch');
    for (const bad of [-1, null, 100_000_001]) {
      await expect(t.w.rpc(t.cashier, 'till_open', { p_store_id: t.store, p_opening_float: bad })).rejects.toThrow('Enter the cash in the drawer (0 or more)');
    }
    await t.w.rpc(t.cashier, 'till_open', { p_store_id: t.store, p_opening_float: 0 });
    await expect(t.w.rpc(t.cashier, 'till_open', { p_store_id: t.store, p_opening_float: 0 })).rejects.toThrow('Your till is already open');
    // someone else may open their own
    await t.w.rpc(t.owner, 'till_open', { p_store_id: t.store, p_opening_float: 0 });
    expect(t.w.get<R>("SELECT count(*) AS c FROM till_sessions WHERE status = 'open'").c).toBe(2);
  });

  it('two opens sent together give one till', async () => {
    const t = setup();
    const results = await Promise.allSettled([1, 2, 3].map(() => t.w.rpc(t.cashier, 'till_open', { p_store_id: t.store, p_opening_float: 100 })));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results) if (r.status === 'rejected') expect(String(r.reason.message)).toBe('Your till is already open');
    expect(t.w.get<R>('SELECT count(*) AS c FROM till_sessions').c).toBe(1);
  });

  it('a shared till account acting as a cashier opens in the cashier\'s name', async () => {
    const t = setup();
    t.w.run("INSERT INTO till_acting_cashiers (store_id, account_id, cashier_id, expires_at) VALUES (?, ?, ?, '2099-01-01T00:00:00.000Z')", t.store, t.owner, t.cashier);
    const n = await t.w.rpc<R>(t.owner, 'till_open', { p_store_id: t.store, p_opening_float: 0 });
    expect(n.opened_by).toBe('Bayo');
    expect(t.w.get<R>('SELECT opened_by, opened_cashier_id FROM till_sessions WHERE id = ?', n.session_id)).toEqual({ opened_by: t.owner, opened_cashier_id: t.cashier });
  });
});

describe('a day on the till (till.test.mjs)', () => {
  it('open, sell, cash movements and refunds give the expected cash; voids leave it; closing stores the Z report', async () => {
    const t = setup();
    await t.w.rpc(t.owner, 'till_set_required', { p_store_id: t.store, p_required: true });
    const opened = await t.w.rpc<R>(t.cashier, 'till_open', { p_store_id: t.store, p_opening_float: 5000 });
    const session = opened.session_id;
    expect(opened.opening_float).toBe(5000);
    // 2 x 3200 = 6400, paid 10000 cash: change 3600
    const a = await t.sell(t.cashier, [{ productId: t.milk, quantity: 2 }], cash(10000));
    expect(a.till_session_id).toBe(session);
    // 3200 by card: not cash
    const card = await t.sell(t.cashier, [{ productId: t.milk, quantity: 1 }], [{ method: 'card', amount: 3200, verificationStatus: 'verified' }]);
    const out = await t.w.rpc<R>(t.cashier, 'till_cash_move', { p_session_id: session, p_kind: 'out', p_amount: 1500, p_reason: '  Paid the delivery man ' });
    expect(out.cash_out).toBe(1500);
    expect(out.movements[0]).toMatchObject({ kind: 'out', amount: 1500, reason: 'Paid the delivery man', by: 'Bayo' });
    await t.w.rpc(t.cashier, 'till_cash_move', { p_session_id: session, p_kind: 'in', p_amount: 500, p_reason: 'Float top-up' });
    // cash refund of 1000 by the owner (no till of their own: the store's only open one)
    await t.w.rpc(t.owner, 'process_refund', { p_sale_id: a.id, p_amount: 1000, p_reason: 'Damaged tin', p_method: 'cash' });
    const n = await t.w.rpc<R>(t.cashier, 'till_current', { p_store_id: t.store });
    expect(n.session_id).toBe(session);
    expect(n.sales_count).toBe(2);
    expect(n.sales_total).toBe(9600);
    expect(n.by_method).toEqual({ cash: 10000, card: 3200 });
    expect(n.cash_taken).toBe(10000);
    expect(n.change_given).toBe(3600);
    expect(n.refunds_count).toBe(1);
    expect(n.refunds_total).toBe(1000);
    expect(n.refunds_cash).toBe(1000);
    expect(n.cashiers).toEqual([{ name: 'Bayo', sales: 2, total: 9600 }]);
    // 5000 + 10000 - 3600 + 500 - 1500 - 1000
    expect(n.expected_cash).toBe(9400);

    // a voided sale leaves the cash count
    const v = await t.sell(t.cashier, [{ productId: t.milk, quantity: 1 }], cash(3200));
    await t.w.rpc(t.owner, 'void_sale', { p_sale_id: v.id, p_reason: 'rang twice' });
    await expect(t.w.rpc(t.outsider, 'till_close', { p_session_id: session, p_counted_cash: 0 })).rejects.toThrow('Till not found');
    await expect(t.w.rpc(t.cashier, 'till_close', { p_session_id: session, p_counted_cash: -5 })).rejects.toThrow('Enter the cash you counted');
    const z = await t.w.rpc<R>(t.cashier, 'till_close', { p_session_id: session, p_counted_cash: 9300, p_notes: '  Short 100, gave change wrong  ' });
    expect(z).toMatchObject({ status: 'closed', expected_cash: 9400, counted_cash: 9300, difference: -100, voids_count: 1, voids_total: 3200,
      closed_by: 'Bayo', notes: 'Short 100, gave change wrong', sales_count: 2 });
    expect(typeof z.closed_at).toBe('string');
    expect(z.movements).toHaveLength(2);
    const row = t.w.get<R>('SELECT * FROM till_sessions WHERE id = ?', session);
    expect(row).toMatchObject({ status: 'closed', closed_by: t.cashier, counted_cash: 9300, expected_cash: 9400, difference: -100 });
    expect(JSON.parse(row.report)).toEqual(z);
    const audit = JSON.parse(t.w.get<R>("SELECT details FROM audit_logs WHERE action = 'TILL_CLOSED'").details);
    expect(audit).toEqual({ expected_cash: 9400, counted_cash: 9300, difference: -100 });

    await expect(t.w.rpc(t.cashier, 'till_cash_move', { p_session_id: session, p_kind: 'in', p_amount: 10, p_reason: 'late' })).rejects.toThrow('This till is already closed');
    await expect(t.w.rpc(t.cashier, 'till_close', { p_session_id: session, p_counted_cash: 1 })).rejects.toThrow('This till is already closed');
    expect(await t.w.rpc(t.cashier, 'till_current', { p_store_id: t.store })).toBeNull();

    // the stored report stays as it was, even if a sale is voided later
    const again = await t.w.rpc<R>(t.owner, 'till_report', { p_session_id: session });
    expect(again.difference).toBe(-100);
    await t.w.rpc(t.owner, 'void_sale', { p_sale_id: card.id, p_reason: 'late void' });
    expect((await t.w.rpc<R>(t.owner, 'till_report', { p_session_id: session })).sales_total).toBe(9600);

    const hist = await t.w.rpc<R[]>(t.owner, 'till_history', { p_store_id: t.store });
    expect(hist[0]).toEqual({ id: session, status: 'closed', opened_at: row.opened_at, closed_at: row.closed_at, opened_by: 'Bayo',
      opening_float: 5000, expected_cash: 9400, counted_cash: 9300, difference: -100, sales_total: 9600 });
    expect(await t.w.rpc(t.outsider, 'till_history', { p_store_id: t.store })).toEqual([]);
  });
});

describe('till_cash_move', () => {
  it('checks the kind, amount, reason and who may move cash', async () => {
    const t = setup();
    const { session_id: s } = await t.w.rpc<R>(t.cashier, 'till_open', { p_store_id: t.store, p_opening_float: 1000 });
    const other = t.w.staff(t.store, 'cashier', 'Tolu');
    await expect(t.w.rpc(other, 'till_cash_move', { p_session_id: s, p_kind: 'in', p_amount: 10, p_reason: 'xx' })).rejects.toThrow('Till not found');
    await expect(t.w.rpc(t.cashier, 'till_cash_move', { p_session_id: 'nope', p_kind: 'in', p_amount: 10, p_reason: 'xx' })).rejects.toThrow('Till not found');
    await expect(t.w.rpc(t.cashier, 'till_cash_move', { p_session_id: s, p_kind: 'sideways', p_amount: 10, p_reason: 'xx' })).rejects.toThrow('Choose money in or money out');
    for (const bad of [0, -5, null, 100_000_001]) {
      await expect(t.w.rpc(t.cashier, 'till_cash_move', { p_session_id: s, p_kind: 'in', p_amount: bad, p_reason: 'xx' })).rejects.toThrow('Enter an amount greater than 0');
    }
    for (const bad of [null, '', ' x ']) {
      await expect(t.w.rpc(t.cashier, 'till_cash_move', { p_session_id: s, p_kind: 'in', p_amount: 10, p_reason: bad })).rejects.toThrow('Add a short reason');
    }
    // a manager may move cash on someone else's till; the reason is cut to 200 characters
    const n = await t.w.rpc<R>(t.manager, 'till_cash_move', { p_session_id: s, p_kind: 'out', p_amount: 99.999, p_reason: 'b'.repeat(250) });
    expect(n.movements[0]).toMatchObject({ kind: 'out', amount: 100, by: 'Kemi' });
    expect(n.movements[0].reason).toHaveLength(200);
    expect(n.expected_cash).toBe(900);
    expect(t.w.get<R>('SELECT created_by, cashier_id FROM till_cash_movements').created_by).toBe(t.manager);
  });

  it('a till closed by someone else since it was read takes no more cash', async () => {
    const t = setup();
    const { session_id: s } = await t.w.rpc<R>(t.cashier, 'till_open', { p_store_id: t.store, p_opening_float: 1000 });
    // close it straight in the database between the read and the write
    const batch = t.w.db.batch.bind(t.w.db);
    t.w.db.batch = (async (list: Parameters<typeof batch>[0]) => {
      t.w.run("UPDATE till_sessions SET status = 'closed', closed_at = '2026-01-01T00:00:00.000Z' WHERE id = ?", s);
      return batch(list);
    }) as typeof batch;
    await expect(t.w.rpc(t.cashier, 'till_cash_move', { p_session_id: s, p_kind: 'in', p_amount: 10, p_reason: 'late' })).rejects.toThrow('This till is already closed');
    expect(t.w.get<R>('SELECT count(*) AS c FROM till_cash_movements').c).toBe(0);
  });
});

describe('till_close', () => {
  it('a manager may close a cashier\'s till; the notes are trimmed and empty notes are null', async () => {
    const t = setup();
    const { session_id: s } = await t.w.rpc<R>(t.cashier, 'till_open', { p_store_id: t.store, p_opening_float: 200 });
    const z = await t.w.rpc<R>(t.manager, 'till_close', { p_session_id: s, p_counted_cash: 250.004, p_notes: '   ' });
    expect(z).toMatchObject({ status: 'closed', closed_by: 'Kemi', opened_by: 'Bayo', expected_cash: 200, counted_cash: 250, difference: 50, notes: null });
    const other = t.w.staff(t.store, 'cashier', 'Tolu');
    const { session_id: s2 } = await t.w.rpc<R>(t.cashier, 'till_open', { p_store_id: t.store, p_opening_float: 0 });
    await expect(t.w.rpc(other, 'till_close', { p_session_id: s2, p_counted_cash: 0 })).rejects.toThrow('Till not found');
    await expect(t.w.rpc(null, 'till_close', { p_session_id: s2, p_counted_cash: 0 })).rejects.toThrow('Till not found');
    for (const bad of [null, 100_000_001]) {
      await expect(t.w.rpc(t.cashier, 'till_close', { p_session_id: s2, p_counted_cash: bad })).rejects.toThrow('Enter the cash you counted');
    }
  });

  it('a sale that lands while the till is being closed is counted in the report', async () => {
    const t = setup();
    const { session_id: s } = await t.w.rpc<R>(t.cashier, 'till_open', { p_store_id: t.store, p_opening_float: 0 });
    // the first time till_close writes, a sale slips in just before
    const batch = t.w.db.batch.bind(t.w.db);
    let slipped = false;
    t.w.db.batch = (async (list: Parameters<typeof batch>[0]) => {
      if (!slipped) {
        slipped = true;
        t.w.db.batch = batch;
        await t.sell(t.cashier, [{ productId: t.milk, quantity: 1 }], cash(3200));
      }
      return batch(list);
    }) as typeof batch;
    const z = await t.w.rpc<R>(t.cashier, 'till_close', { p_session_id: s, p_counted_cash: 3200 });
    expect(z).toMatchObject({ sales_count: 1, sales_total: 3200, expected_cash: 3200, difference: 0 });
    expect(JSON.parse(t.w.get<R>('SELECT report FROM till_sessions WHERE id = ?', s).report).sales_count).toBe(1);
  });
});

describe('till_current, till_report and till_history', () => {
  it('till_current is null for strangers and when no till is open', async () => {
    const t = setup();
    expect(await t.w.rpc(t.cashier, 'till_current', { p_store_id: t.store })).toBeNull();
    await t.w.rpc(t.cashier, 'till_open', { p_store_id: t.store, p_opening_float: 0 });
    expect(await t.w.rpc(t.outsider, 'till_current', { p_store_id: t.store })).toBeNull();
    expect(await t.w.rpc(null, 'till_current', { p_store_id: t.store })).toBeNull();
    // someone else's open till is not yours
    expect(await t.w.rpc(t.owner, 'till_current', { p_store_id: t.store })).toBeNull();
  });

  it('till_report: the opener or someone with reports:view; live numbers while open', async () => {
    const t = setup();
    const { session_id: s } = await t.w.rpc<R>(t.cashier, 'till_open', { p_store_id: t.store, p_opening_float: 0 });
    await t.sell(t.cashier, [{ productId: t.milk, quantity: 1 }], cash(5000));
    expect(await t.w.rpc<R>(t.cashier, 'till_report', { p_session_id: s })).toMatchObject({ status: 'open', sales_total: 3200, change_given: 1800, expected_cash: 3200 });
    expect(await t.w.rpc<R>(t.manager, 'till_report', { p_session_id: s })).toMatchObject({ sales_total: 3200 });
    const other = t.w.staff(t.store, 'cashier', 'Tolu');
    for (const who of [other, t.outsider, null]) await expect(t.w.rpc(who, 'till_report', { p_session_id: s })).rejects.toThrow('Till not found');
    await expect(t.w.rpc(t.owner, 'till_report', { p_session_id: 'missing' })).rejects.toThrow('Till not found');
  });

  it('till_history: newest first, own tills only without reports:view, limit 1 to 200', async () => {
    const t = setup();
    const other = t.w.staff(t.store, 'cashier', 'Tolu');
    const open = (who: string, at: string) => {
      const id = t.w.id('till');
      t.w.run("INSERT INTO till_sessions (id, store_id, opened_by, opening_float, opened_at, status, closed_at) VALUES (?, ?, ?, 10, ?, 'closed', ?)", id, t.store, who, at, at);
      return id;
    };
    const a = open(t.cashier, '2026-01-01T08:00:00.000Z');
    const b = open(other, '2026-01-02T08:00:00.000Z');
    const c = open(t.cashier, '2026-01-03T08:00:00.000Z');
    // a closed till without a stored report adds up its sales instead
    t.w.run("INSERT INTO sales (id, store_id, sale_number, subtotal, total, status, created_by, till_session_id, cashier_id) VALUES ('s1', ?, 'X1', 700, 700, 'completed', ?, ?, ?)", t.store, t.cashier, c, t.cashier);
    expect((await t.w.rpc<R[]>(t.owner, 'till_history', { p_store_id: t.store })).map((r) => r.id)).toEqual([c, b, a]);
    const mine = await t.w.rpc<R[]>(t.cashier, 'till_history', { p_store_id: t.store });
    expect(mine.map((r) => r.id)).toEqual([c, a]);
    expect(mine[0]).toMatchObject({ opened_by: 'Bayo', opening_float: 10, expected_cash: null, counted_cash: null, difference: null, sales_total: 700 });
    expect(await t.w.rpc<R[]>(t.owner, 'till_history', { p_store_id: t.store, p_limit: 1 })).toHaveLength(1);
    expect(await t.w.rpc<R[]>(t.owner, 'till_history', { p_store_id: t.store, p_limit: 0 })).toHaveLength(1);
    expect(await t.w.rpc<R[]>(null, 'till_history', { p_store_id: t.store })).toEqual([]);
  });
});

describe('till_sessions has no triggers to port', () => {
  it('writes to the till tables go through without extra rows', async () => {
    const t = setup();
    const before = t.w.get<R>('SELECT count(*) AS c FROM audit_logs').c;
    await new Tx(t.w.db, t.owner).sql("INSERT INTO till_sessions (id, store_id, opened_by) VALUES ('x', ?, ?)", t.store, t.owner)
      .sql("INSERT INTO till_cash_movements (session_id, store_id, kind, amount, reason, created_by) VALUES ('x', ?, 'in', 5, 'top up', ?)", t.store, t.owner).run();
    expect(t.w.get<R>('SELECT count(*) AS c FROM audit_logs').c).toBe(before);
  });
});
