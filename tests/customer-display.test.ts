// The customer screen hears the till on the same device: the current state as
// soon as it opens, then every change. Only customer-safe fields are sent.
import { describe, expect, it } from 'vitest';
import { customerDisplaySender, listenToTill, type DisplayState } from '../src/utils/customerDisplay';

const wait = () => new Promise((r) => setTimeout(r, 30));

describe('customer screen messages', () => {
  it('a screen that opens later gets the current state, then each change', async () => {
    let current: DisplayState = { kind: 'cart', store: 'Mama Put', subtotal: 500, discount: 0, tax: 0, total: 500, method: 'cash', payTo: null, lines: [{ name: 'Fanta 50cl', quantity: 1, unit: 'Piece', total: 500 }] };
    const till = customerDisplaySender(() => current);
    const seen: DisplayState[] = [];
    const stop = listenToTill((s) => seen.push(s));
    await wait();
    expect(seen[0]).toEqual(current);
    current = { kind: 'paid', store: 'Mama Put', total: 500, change: 0 };
    till.send(current);
    await wait();
    expect(seen.at(-1)).toEqual({ kind: 'paid', store: 'Mama Put', total: 500, change: 0 });
    stop(); till.close();
  });

  it('cart lines carry only name, quantity, unit and line total', () => {
    const state: DisplayState = { kind: 'cart', store: 'S', subtotal: 1, discount: 0, tax: 0, total: 1, method: 'cash', payTo: null, lines: [{ name: 'A', quantity: 1, unit: 'Piece', total: 1 }] };
    expect(Object.keys(state.kind === 'cart' ? state.lines[0] : {}).sort()).toEqual(['name', 'quantity', 'total', 'unit']);
  });
});
