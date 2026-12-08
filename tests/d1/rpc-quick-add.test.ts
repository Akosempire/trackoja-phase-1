// Adding a product at the register: managers and owners just add it; a
// cashier needs a manager or the owner to approve with their PIN.
import { describe, expect, it } from 'vitest';
import { makeWorld } from './fixtures';

type R = Record<string, any>;

async function setup() {
  const w = makeWorld();
  const { owner, store } = w.business('Quick Shop', 'Ada');
  const manager = w.staff(store, 'manager', 'Musa');
  const cashier = w.staff(store, 'cashier', 'Bayo');
  for (const [user, pin] of [[owner, '7391'], [manager, '5502'], [cashier, '4829']]) {
    await w.rpc(owner, 'set_staff_pin', { p_store_id: store, p_user_id: user, p_pin: pin });
  }
  const add = (who: string, extra: R = {}) => w.rpc<R>(who, 'quick_add_product', { p_store_id: store, p_name: 'Golden Penny Spaghetti', p_price: 950, p_barcode: '6151100000017', p_quantity: 12, ...extra });
  const approve = (who: string, pin: string) => w.rpc<R>(who, 'request_manager_override', { p_store_id: store, p_action: 'add_product', p_pin: pin });
  return { w, owner, store, manager, cashier, add, approve };
}

describe('quick_add_product', () => {
  it('a manager adds a product with its stock and barcode, no PIN needed', async () => {
    const t = await setup();
    const p = await t.add(t.manager);
    expect(p).toMatchObject({ name: 'Golden Penny Spaghetti', selling_price: 950, stock_qty: 12, barcode: '6151100000017', created_by: t.manager });
    expect(t.w.get<R>("SELECT movement_type, quantity, reason FROM inventory_movements WHERE product_id = ?", p.id))
      .toEqual({ movement_type: 'adjustment', quantity: 12, reason: 'Added at the register' });
  });

  it('a cashier is turned away without approval', async () => {
    const t = await setup();
    await expect(t.add(t.cashier)).rejects.toThrow('A manager or the owner needs to approve adding a product with their PIN');
  });

  it('a cashier adds it once a manager approves; the approval is used up and recorded', async () => {
    const t = await setup();
    const ok = await t.approve(t.cashier, '5502');
    expect(ok).toMatchObject({ ok: true, approver_name: expect.any(String) });
    const p = await t.add(t.cashier, { p_approval_id: ok.approval_id });
    expect(p.created_by).toBe(t.manager);
    expect(t.w.get<R>('SELECT used_for FROM manager_approvals WHERE id = ?', ok.approval_id).used_for).toBe(p.id);
    // the same approval can't add a second product
    await expect(t.add(t.cashier, { p_name: 'Another', p_barcode: '6151100000024', p_approval_id: ok.approval_id }))
      .rejects.toThrow('A manager or the owner needs to approve');
  });

  it("a cashier's own PIN can't approve it", async () => {
    const t = await setup();
    const r = await t.approve(t.cashier, '4829');
    expect(r).toMatchObject({ ok: false, error: 'That PIN belongs to someone who cannot approve this. Ask a manager or the owner' });
  });

  it('refuses a barcode already in the store, a blank name and a negative price', async () => {
    const t = await setup();
    await t.add(t.owner);
    await expect(t.add(t.owner, { p_name: 'Copy' })).rejects.toThrow('That barcode is already on Golden Penny Spaghetti');
    await expect(t.add(t.owner, { p_name: '  ', p_barcode: null })).rejects.toThrow('Enter the product name');
    await expect(t.add(t.owner, { p_price: -1, p_barcode: null })).rejects.toThrow('Enter a price of 0 or more');
  });
});
