// The shared test business works, and the core pieces (assert, updated_at) behave
import { describe, expect, it } from 'vitest';
import { makeWorld } from './fixtures';
import { Tx } from '../../workers/api/src/rpc/kit';

describe('fixtures and kit', () => {
  it('builds a business the access rules recognise', async () => {
    const w = makeWorld();
    const { owner, store } = w.business();
    const cashier = w.staff(store, 'cashier');
    expect(await w.access(owner).can(store, 'product:create')).toBe(true);
    expect(await w.access(cashier).can(store, 'product:create')).toBe(false);
    expect(await w.access(cashier).can(store, 'sales:create')).toBe(true);
  });

  it('tx.assert stops the whole batch with its message', async () => {
    const w = makeWorld();
    const { owner, store } = w.business();
    const p = w.product(store, owner, { stock: 2 });
    const tx = new Tx(w.db)
      .sql('UPDATE products SET stock_qty = stock_qty - 5 WHERE id = ?', p)
      .assert('Not enough stock for Fanta 50cl', '(SELECT stock_qty FROM products WHERE id = ?) >= 0', p);
    await expect(tx.run()).rejects.toThrow('Not enough stock for Fanta 50cl');
    expect(w.get<{ stock_qty: number }>('SELECT stock_qty FROM products WHERE id = ?', p).stock_qty).toBe(2);
  });

  it('updated_at moves on its own', async () => {
    const w = makeWorld();
    const { owner, store } = w.business();
    const p = w.product(store, owner);
    w.run("UPDATE products SET updated_at = '2020-01-01T00:00:00.000Z' WHERE id = ?", p);
    w.run("UPDATE products SET name = 'Fanta 35cl' WHERE id = ?", p);
    expect(w.get<{ updated_at: string }>('SELECT updated_at FROM products WHERE id = ?', p).updated_at > '2026').toBe(true);
  });
});
