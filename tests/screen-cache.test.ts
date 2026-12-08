// Page lists kept on the device: shown at once after reopening the app, for the
// same person only, for up to 3 days, and gone after sign-out.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Cache = typeof import('../src/utils/screenCache');
type Kv = typeof import('../src/utils/kv-store');

// a fresh app start that shares the same device storage
async function reopen(kv: Kv): Promise<Cache> {
  vi.resetModules();
  vi.doMock('../src/utils/kv-store', () => kv);
  return import('../src/utils/screenCache');
}

describe('saved page lists', () => {
  let kv: Kv;
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.resetModules();
    kv = await import('../src/utils/kv-store');
    await kv.deviceKv().del('screens');
  });
  afterEach(() => { vi.useRealTimers(); vi.doUnmock('../src/utils/kv-store'); });

  it('come back after reopening the app, for the same person', async () => {
    const a = await reopen(kv);
    a.setScreensOwner('ada');
    a.saveScreen('products:s1', [{ name: 'Peak Milk Tin' }]);
    await vi.advanceTimersByTimeAsync(1100);
    const b = await reopen(kv);
    await b.loadSavedScreens();
    b.setScreensOwner('ada');
    expect(b.readScreen('products:s1')).toEqual([{ name: 'Peak Milk Tin' }]);
  });

  it('are dropped when someone else signs in on the device', async () => {
    const a = await reopen(kv);
    a.setScreensOwner('ada');
    a.saveScreen('customers:s1', [{ name: 'Bola' }]);
    await vi.advanceTimersByTimeAsync(1100);
    const b = await reopen(kv);
    await b.loadSavedScreens();
    b.setScreensOwner('tunde');
    expect(b.readScreen('customers:s1')).toBeNull();
    expect(await kv.deviceKv().get('screens')).toBeUndefined();
  });

  it('are dropped after 3 days, and on sign-out', async () => {
    const a = await reopen(kv);
    a.setScreensOwner('ada');
    a.saveScreen('sales:s1:', [1]);
    await vi.advanceTimersByTimeAsync(1100);
    const b = await reopen(kv);
    await b.loadSavedScreens(Date.now() + 3 * 86_400_000 + 1);
    expect(b.readScreen('sales:s1:')).toBeNull();

    const c = await reopen(kv);
    c.setScreensOwner('ada');
    c.saveScreen('staff:s1', [1]);
    await vi.advanceTimersByTimeAsync(1100);
    c.forgetScreens();
    await vi.advanceTimersByTimeAsync(10);
    const d = await reopen(kv);
    await d.loadSavedScreens();
    expect(d.readScreen('staff:s1')).toBeNull();
  });
});
