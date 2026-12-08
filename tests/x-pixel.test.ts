// X ads pixel: off unless the IDs are filled in and the site is trackoja.cv,
// and never able to break the app.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { X_EVENTS, X_PIXEL_ID, isTrackedHost, loadXPixel, trackX, trackXOnce } from '../src/utils/x-pixel';

describe('X ads pixel', () => {
  afterEach(() => { delete window.twq; });

  it('reports only on trackoja.cv and its subdomains', () => {
    expect(isTrackedHost('trackoja.cv')).toBe(true);
    expect(isTrackedHost('www.trackoja.cv')).toBe(true);
    expect(isTrackedHost('localhost')).toBe(false);
    expect(isTrackedHost('trackoja-phase-1.pages.dev')).toBe(false);
    expect(isTrackedHost('nottrackoja.cv')).toBe(false);
  });

  it('stays off while the IDs are placeholders', () => {
    expect(X_PIXEL_ID.startsWith('<')).toBe(true);
    loadXPixel();
    expect(window.twq).toBeUndefined();
    const twq = vi.fn();
    window.twq = twq;
    trackX('signup', { status: 'completed' });
    trackXOnce('firstSale');
    expect(twq).not.toHaveBeenCalled();
    expect(Object.values(X_EVENTS).every((id) => id.startsWith('<'))).toBe(true);
  });

  it('never throws, even when the X script fails', () => {
    window.twq = () => { throw new Error('blocked by an ad blocker'); };
    expect(() => { trackX('startSignup'); trackXOnce('firstSale'); }).not.toThrow();
  });
});
