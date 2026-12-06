// Pieces, packs and cartons: Fanta at N500 a bottle, 12 bottles a pack, 4 packs a carton.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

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

let owner, store, fanta;
const stock = async (id) => Number((await one('select stock_qty from public.products where id=$1', [id])).stock_qty);
const sell = (items, amount) => as(owner, 'select (public.create_sale($1, $2::jsonb, $3::jsonb, null, null, 0, null, null)).id', [
  store, JSON.stringify(items), JSON.stringify([{ method: 'cash', amount, verificationStatus: 'verified' }]),
]).then((r) => r.rows[0].id);
const line = (saleId) => one('select * from public.sale_items where sale_id=$1', [saleId]);

test.before(async () => {
  const s = Date.now();
  owner = (await one('insert into auth.users(email) values ($1) returning id', [`carton-${s}@a.test`])).id;
  store = (await as(owner, "select public.create_onboarding_business('Rash Drinks', 'Yaba', 'general_retail') j")).rows[0].j.store_id;
  await pool.query('update public.store_settings set require_open_till = false where store_id = $1', [store]);
  await pool.query("update public.organizations set billing_status='active' where id=(select org_id from public.stores where id=$1)", [store]);
  fanta = (await one(`insert into public.products(store_id,name,sku,unit,selling_price,stock_qty,pack_name,pack_size,carton_name,carton_size,created_by)
    values ($1,'Fanta 50cl','FAN-50','Bottle',500,96,'Pack',12,'Carton',4,$2) returning id`, [store, owner])).id;
});
test.after(() => pool.end());

test('a pack is 12 bottles at the bottle price: N6,000', async () => {
  const id = await sell([{ productId: fanta, quantity: 1, unit: 'pack' }], 6000);
  const l = await line(id);
  assert.equal(Number(l.line_total), 6000);
  assert.equal(Number(l.quantity), 12); assert.equal(l.pack_name, 'Pack'); assert.equal(Number(l.pack_size), 12);
  assert.equal(await stock(fanta), 84);
});

test('a carton is 4 packs: 48 bottles, N24,000', async () => {
  const id = await sell([{ productId: fanta, quantity: 1, unit: 'carton' }], 24000);
  const l = await line(id);
  assert.equal(Number(l.line_total), 24000);
  assert.equal(Number(l.quantity), 48, 'stock goes down by 48 bottles');
  assert.equal(Number(l.pack_qty), 1); assert.equal(l.pack_name, 'Carton'); assert.equal(Number(l.pack_size), 48);
  assert.equal(Number(l.pack_price), 24000); assert.equal(Number(l.unit_price), 500);
  assert.equal(await stock(fanta), 36);
});

test('a lower pack or carton price is a bulk discount; the carton follows the pack unless it has its own', async () => {
  await pool.query('update public.products set pack_price = 5700, stock_qty = 200 where id = $1', [fanta]);
  const pack = await sell([{ productId: fanta, quantity: 2, unit: 'pack' }], 11400);
  assert.equal(Number((await line(pack)).line_total), 11400);
  const carton = await sell([{ productId: fanta, quantity: 1, unit: 'carton' }], 22800);
  assert.equal(Number((await line(carton)).line_total), 4 * 5700, 'carton = 4 x the pack price');
  await pool.query('update public.products set carton_price = 22000 where id = $1', [fanta]);
  const own = await sell([{ productId: fanta, quantity: 1, unit: 'carton' }], 22000);
  assert.equal(Number((await line(own)).line_total), 22000);
  assert.equal(await stock(fanta), 200 - 24 - 48 - 48);
});

test('one sale mixes a carton, a pack and loose bottles from one stock', async () => {
  await pool.query('update public.products set pack_price = null, carton_price = null, stock_qty = 100 where id = $1', [fanta]);
  const id = await sell([{ productId: fanta, quantity: 1, unit: 'carton' }, { productId: fanta, quantity: 1, unit: 'pack' }, { productId: fanta, quantity: 3 }], 24000 + 6000 + 1500);
  assert.equal(Number((await one('select total from public.sales where id=$1', [id])).total), 31500);
  assert.equal(await stock(fanta), 100 - 48 - 12 - 3);
});

test("can't sell a carton when fewer bottles are left", async () => {
  await pool.query('update public.products set stock_qty = 40 where id = $1', [fanta]);
  await assert.rejects(sell([{ productId: fanta, quantity: 1, unit: 'carton' }], 24000), /stock/i);
  assert.equal(await stock(fanta), 40);
});

test('voiding a carton sale puts all 48 bottles back', async () => {
  await pool.query('update public.products set stock_qty = 100 where id = $1', [fanta]);
  const id = await sell([{ productId: fanta, quantity: 1, unit: 'carton' }], 24000);
  assert.equal(await stock(fanta), 52);
  await as(owner, "select public.void_sale($1, 'Wrong customer')", [id]);
  assert.equal(await stock(fanta), 100);
});

test('a product with a pack but no carton is not sold by the carton', async () => {
  const p = (await one(`insert into public.products(store_id,name,sku,selling_price,stock_qty,pack_size,created_by) values ($1,'Biscuit','BIS-1',100,100,10,$2) returning id`, [store, owner])).id;
  await assert.rejects(sell([{ productId: p, quantity: 1, unit: 'carton' }], 1000), /isn't sold by the carton/);
});

test('a carton needs a pack; removing the pack removes the carton', async () => {
  const bad = await one(`insert into public.products(store_id,name,sku,selling_price,carton_size,created_by) values ($1,'No pack','NOP-1',1,4,$2) returning carton_size`, [store, owner]);
  assert.equal(bad.carton_size, null, 'no pack, so no carton');
  await pool.query('update public.products set pack_size = null where id = $1', [fanta]);
  const p = await one('select carton_size, carton_name, carton_price from public.products where id = $1', [fanta]);
  assert.equal(p.carton_size, null); assert.equal(p.carton_name, null);
  await pool.query("update public.products set pack_size = 12, pack_name = 'Pack', carton_size = 4, carton_name = 'Carton' where id = $1", [fanta]);
});

test('Usetally gets a carton line as cartons at the carton price', async () => {
  await pool.query('update public.products set stock_qty = 100 where id = $1', [fanta]);
  const id = await sell([{ productId: fanta, quantity: 1, unit: 'carton' }], 24000);
  const p = (await one('select public.usetally_sale_payload($1) p', [id])).p;
  assert.equal(p.items[0].name, 'Fanta 50cl (Carton of 48)');
  assert.equal(p.items[0].unit_price_minor, 2400000);
});

test('the app can read carton columns but not cost', async () => {
  const r = await as(owner, 'select carton_name, carton_size, carton_price from public.products where id = $1', [fanta]);
  assert.equal(r.rows[0].carton_name, 'Carton');
  await assert.rejects(as(owner, 'select cost_price from public.products where id = $1', [fanta]), /permission/);
});
