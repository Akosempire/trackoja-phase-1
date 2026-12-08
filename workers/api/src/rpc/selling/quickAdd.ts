// quick_add_product: add a product from the register without leaving the sale.
// Someone allowed to add products (owner, manager, admin) just adds it. A
// cashier who isn't needs a manager or the owner to approve with their PIN
// first (request_manager_override with 'add_product'); the product is then
// saved as added by that approver, and the approval records what it was for.
import { Access, Tx, num, one, str, type Args, type Row } from '../kit';
import { addMovement, consumeApproval, fail, isActiveMember, requireAuth, runGuarded } from './common';

export async function quickAddProduct(a: Access, args: Args): Promise<Row> {
  const account = requireAuth(a);
  const storeId = str(args, 'p_store_id');
  if (!storeId || !(await isActiveMember(a, storeId, account))) throw fail('You cannot sell in this branch');

  const name = (str(args, 'p_name') ?? '').trim();
  if (!name) throw fail('Enter the product name');
  if (name.length > 120) throw fail('Use a shorter product name');
  const price = num(args, 'p_price');
  if (price == null || !Number.isFinite(price) || price < 0) throw fail('Enter a price of 0 or more');
  const qty = Math.trunc(num(args, 'p_quantity') ?? 0);
  if (qty < 0) throw fail('Enter how many you have, 0 or more');
  const barcode = (str(args, 'p_barcode') ?? '').trim() || null;
  if (barcode && barcode.length > 64) throw fail('That barcode is too long');

  if (barcode) {
    const taken = await one<{ name: string }>(a.db, "SELECT name FROM products WHERE store_id = ? AND barcode = ? AND status <> 'archived'", [storeId, barcode]);
    if (taken) throw fail(`That barcode is already on ${taken.name}`);
  }

  const tx = new Tx(a.db, account);
  const id = crypto.randomUUID();
  let addedBy = await a.effectiveUserId(storeId);
  if (!(await a.can(storeId, 'product:create'))) {
    const msg = 'A manager or the owner needs to approve adding a product with their PIN';
    const approver = await consumeApproval(a, tx, storeId, 'add_product', str(args, 'p_approval_id'), id, msg);
    if (!approver) throw fail(msg);
    addedBy = approver;
  }

  const sku = `REG-${id.replace(/-/g, '').slice(0, 8).toUpperCase()}`;
  tx.sql(`INSERT INTO products (id, store_id, name, sku, barcode, unit, cost_price, selling_price, track_inventory, stock_qty, created_by)
    VALUES (?, ?, ?, ?, ?, 'pcs', 0, ?, 1, 0, ?)`, id, storeId, name, sku, barcode, price, addedBy);
  if (qty > 0) {
    addMovement(tx, { storeId, productId: id, type: 'adjustment', quantity: qty, reason: 'Added at the register', createdBy: addedBy ?? account });
  }
  await runGuarded(a, tx);
  return (await one<Row>(a.db, 'SELECT id, store_id, name, sku, barcode, selling_price, stock_qty, created_by FROM products WHERE id = ?', [id]))!;
}
