// A sale is recorded once, even when the phone sends it twice.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { randomUUID } from 'node:crypto';

const pool = new pg.Pool();
const one = async (sql, p = []) => (await pool.query(sql, p)).rows[0];
async function as(userId, sql, p = []) {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query('set local role authenticated');
    await c.query("select set_config('request.jwt.claim.sub', $1, true)", [userId]);
    const r = await c.query(sql, p);
    await c.query('commit');
    return r;
  } catch (e) { await c.query('rollback'); throw e; } finally { c.release(); }
}

let owner, store, soap;
const stock = async () => Number((await one('select stock_qty from public.products where id=$1', [soap])).stock_qty);
const sell = (clientId, qty = 1) => as(owner, 'select (public.create_sale($1, $2::jsonb, $3::jsonb, null, null, 0, null, null, $4)).id', [
  store, JSON.stringify([{ productId: soap, quantity: qty }]), JSON.stringify([{ method: 'cash', amount: 900 * qty, verificationStatus: 'verified' }]), clientId,
]).then((r) => r.rows[0].id);
const salesCount = async () => Number((await one('select count(*) n from public.sales where store_id=$1', [store])).n);

test.before(async () => {
  const s = Date.now();
  owner = (await one('insert into auth.users(email) values ($1) returning id', [`once-${s}@a.test`])).id;
  store = (await as(owner, "select public.create_onboarding_business('Mama Ngozi Store', 'Ikeja', 'general_retail') j")).rows[0].j.store_id;
  await pool.query('update public.store_settings set require_open_till = false where store_id = $1', [store]);
  await pool.query("update public.organizations set billing_status='active' where id=(select org_id from public.stores where id=$1)", [store]);
  soap = (await one("insert into public.products(store_id,name,sku,selling_price,stock_qty,created_by) values ($1,'Dettol Soap','DET-1',900,20,$2) returning id", [store, owner])).id;
});
test.after(() => pool.end());

test('the same sale sent twice is recorded once, and stock goes down once', async () => {
  const id = randomUUID();
  const first = await sell(id);
  const again = await sell(id);
  assert.equal(again, first, 'the retry gets the sale saved the first time');
  assert.equal(await salesCount(), 1);
  assert.equal(await stock(), 19);
});

test('two sales with different IDs are two sales', async () => {
  await sell(randomUUID());
  await sell(randomUUID());
  assert.equal(await salesCount(), 3);
  assert.equal(await stock(), 17);
});

test('a sale with no ID (an older app) still works', async () => {
  const r = await as(owner, 'select (public.create_sale($1, $2::jsonb, $3::jsonb, null, null, 0, null, null)).id', [
    store, JSON.stringify([{ productId: soap, quantity: 1 }]), JSON.stringify([{ method: 'cash', amount: 900, verificationStatus: 'verified' }]),
  ]);
  assert.ok(r.rows[0].id);
  assert.equal(await stock(), 16);
});

test('the same ID in another branch is a different sale', async () => {
  const id = randomUUID();
  await sell(id);
  const other = (await as(owner, "select public.create_onboarding_business('Second Shop', 'Yaba', 'general_retail') j")).rows[0].j.store_id;
  await pool.query('update public.store_settings set require_open_till = false where store_id = $1', [other]);
  await pool.query("update public.organizations set billing_status='active' where id=(select org_id from public.stores where id=$1)", [other]);
  const p = (await one("insert into public.products(store_id,name,sku,selling_price,stock_qty,created_by) values ($1,'Soap','S-1',900,5,$2) returning id", [other, owner])).id;
  const r = await as(owner, 'select (public.create_sale($1, $2::jsonb, $3::jsonb, null, null, 0, null, null, $4)).store_id s', [
    other, JSON.stringify([{ productId: p, quantity: 1 }]), JSON.stringify([{ method: 'cash', amount: 900, verificationStatus: 'verified' }]), id,
  ]);
  assert.equal(r.rows[0].s, other);
});

test('lot stock is taken in the same step as the sale', async () => {
  const fabric = (await one("insert into public.products(store_id,name,sku,unit,selling_price,stock_qty,created_by) values ($1,'Ankara','ANK-1','metre',2000,0,$2) returning id", [store, owner])).id;
  const roll = (await as(owner, "select (public.receive_stock_lot(p_store_id := $1, p_product_id := $2, p_lot_type := 'roll', p_quantity := 30, p_identifier := 'ROLL-1')).id", [store, fabric])).rows[0].id;
  const sale = (await as(owner, 'select (public.create_sale($1, $2::jsonb, $3::jsonb, null, null, 0, null, null, $4)).id', [
    store, JSON.stringify([{ productId: fabric, quantity: 4 }]), JSON.stringify([{ method: 'cash', amount: 8000, verificationStatus: 'verified' }]), randomUUID(),
  ])).rows[0].id;
  const line = await one('select lot_id from public.sale_items where sale_id=$1', [sale]);
  assert.equal(line.lot_id, roll, 'the line carries the roll it came from');
  assert.equal(Number((await one('select qty_available from public.stock_lots where id=$1', [roll])).qty_available), 26);
});
