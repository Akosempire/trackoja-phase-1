// lookup_barcode: fill in a product from its barcode using this business's own
// products, then free product databases (Open Food Facts family, UPCitemdb).
import { afterEach, describe, expect, it } from 'vitest';
import { makeWorld } from './fixtures';
import { isGtin, productName, useBarcodeFetcher } from '../../workers/api/src/rpc/stock/barcode';

type R = Record<string, any>;
const COKE = '5449000000996';
afterEach(() => useBarcodeFetcher(null));

/** A pretend internet: answers by URL start, and remembers what was asked */
function internet(answers: Record<string, unknown>) {
  const asked: string[] = [];
  useBarcodeFetcher(async (input) => {
    const url = String(input);
    asked.push(url);
    const hit = Object.entries(answers).find(([start]) => url.startsWith(start));
    return hit ? new Response(JSON.stringify(hit[1]), { status: 200 }) : new Response('{"status":0}', { status: 404 });
  });
  return asked;
}

describe('lookup_barcode', () => {
  it('finds it on Open Food Facts, names it well, and remembers the answer', async () => {
    const w = makeWorld();
    const { owner, store } = w.business();
    const asked = internet({ 'https://world.openfoodfacts.org/': { status: 1, product: { product_name: 'Coca-Cola Original', brands: 'COCA-COLA SERVICES SA/NV', quantity: '330 ml', image_front_url: 'https://images.openfoodfacts.org/c.jpg' } } });
    const r = await w.rpc<R>(owner, 'lookup_barcode', { p_store_id: store, p_barcode: COKE });
    expect(r).toEqual({ found: true, source: 'Open Food Facts', name: 'Coca-Cola Original 330 ml', brand: 'COCA-COLA SERVICES SA/NV', quantity: '330 ml', image_url: 'https://images.openfoodfacts.org/c.jpg' });
    const before = asked.length;
    expect((await w.rpc<R>(owner, 'lookup_barcode', { p_store_id: store, p_barcode: COKE })).name).toBe('Coca-Cola Original 330 ml');
    expect(asked.length).toBe(before);
  });

  it('uses this business’s own product first, with no outside lookup and no price', async () => {
    const w = makeWorld();
    const { owner, store } = w.business();
    w.product(store, owner, { name: 'Peak Milk Tin 400g' });
    const pid = w.get<R>('SELECT id FROM products WHERE store_id = ?', store).id;
    w.run('UPDATE products SET barcode = ? WHERE id = ?', COKE, pid);
    const asked = internet({});
    const r = await w.rpc<R>(owner, 'lookup_barcode', { p_store_id: store, p_barcode: COKE });
    expect(r).toMatchObject({ found: true, source: 'Your products', name: 'Peak Milk Tin 400g' });
    expect(Object.keys(r)).not.toContain('price');
    expect(asked).toEqual([]);
  });

  it('falls back to UPCitemdb, and says not found when nobody knows it', async () => {
    const w = makeWorld();
    const { owner, store } = w.business();
    internet({ 'https://api.upcitemdb.com/': { code: 'OK', items: [{ title: 'Dettol Antiseptic Liquid', brand: 'Dettol', size: '500ml', images: ['http://x/a.jpg', 'https://x/b.jpg'] }] } });
    expect(await w.rpc<R>(owner, 'lookup_barcode', { p_store_id: store, p_barcode: '6001106104214' })).toMatchObject({ found: true, source: 'UPCitemdb', name: 'Dettol Antiseptic Liquid 500ml', image_url: 'https://x/b.jpg' });
    internet({});
    expect(await w.rpc<R>(owner, 'lookup_barcode', { p_store_id: store, p_barcode: '4006381333931' })).toMatchObject({ found: false });
  });

  it('never sends shop-made codes outside, limits lookups a minute, and needs product or sales rights', async () => {
    const w = makeWorld();
    const { owner, store } = w.business();
    const asked = internet({});
    expect(await w.rpc<R>(owner, 'lookup_barcode', { p_store_id: store, p_barcode: 'REG-0001' })).toMatchObject({ found: false });
    expect(await w.rpc<R>(owner, 'lookup_barcode', { p_store_id: store, p_barcode: '5449000000997' })).toMatchObject({ found: false });
    expect(asked).toEqual([]);
    for (let i = 0; i < 25; i++) {
      const base = String(400638133390 + i).padStart(12, '0');
      const digits = base.split('').map(Number).reverse();
      const check = (10 - (digits.reduce((s, d, j) => s + d * (j % 2 === 0 ? 3 : 1), 0) % 10)) % 10;
      await w.rpc(owner, 'lookup_barcode', { p_store_id: store, p_barcode: base + check });
    }
    expect(w.get<R>('SELECT count(*) AS n FROM barcode_lookups').n).toBe(20);
    const other = w.business('Other', 'Bola');
    await expect(w.rpc(other.owner, 'lookup_barcode', { p_store_id: store, p_barcode: COKE })).rejects.toThrow("You can't add products in this store");
  });

  it('checks barcodes and builds names', () => {
    expect(isGtin(COKE)).toBe(true);
    expect(isGtin('5449000000997')).toBe(false);
    expect(isGtin('96385074')).toBe(true);
    expect(isGtin('036000291452')).toBe(true);
    expect(isGtin('12345')).toBe(false);
    expect(productName('Full Cream Milk Powder', 'Peak', '400 g')).toBe('Peak Full Cream Milk Powder 400 g');
    expect(productName('Peak Milk 400g', 'Peak', '400 g')).toBe('Peak Milk 400g');
    expect(productName(null, 'Peak', '1kg')).toBeNull();
  });
});
