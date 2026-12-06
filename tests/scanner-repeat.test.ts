// The camera reads one barcode many times a second: the register must add it once.
import { describe, it, expect } from 'vitest';
import { makeRepeatGuard } from '../src/components/BarcodeScanner';

describe('continuous scanning', () => {
  it('counts the same code once while it stays in view, and again after a pause', () => {
    let t = 0;
    const fresh = makeRepeatGuard(1500, () => t);
    expect(fresh('5449000000996')).toBe(true);
    t = 200; expect(fresh('5449000000996')).toBe(false);
    t = 1400; expect(fresh('5449000000996')).toBe(false); // still in view: the window restarts
    t = 3000; expect(fresh('5449000000996')).toBe(true);  // put down, picked up again
  });
  it('a different item scans straight away', () => {
    let t = 0;
    const fresh = makeRepeatGuard(1500, () => t);
    expect(fresh('111')).toBe(true);
    t = 100; expect(fresh('222')).toBe(true);
    t = 200; expect(fresh('111')).toBe(true);
  });
});
