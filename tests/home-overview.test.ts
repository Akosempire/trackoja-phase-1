// The home screen overview: periods, days and smooth lines
import { describe, expect, it } from 'vitest';
import { byDay, periodRange } from '../src/utils/periods';
import { smoothPath } from '../src/components/home/chart-path';

describe('overview periods', () => {
  const now = new Date(2026, 11, 6, 19, 30);
  it('last 7 days ends today and compares with the 7 days before', () => {
    const r = periodRange('7d', now);
    expect(r.days).toHaveLength(7);
    expect(r.days[0].getDate()).toBe(30);
    expect(r.days[6].getDate()).toBe(6);
    expect(r.prevFrom.getDate()).toBe(23);
    expect(r.to.getDate()).toBe(7);
  });
  it('this month runs from the 1st', () => {
    const r = periodRange('month', now);
    expect(r.days).toHaveLength(6);
    expect(r.days[0].getDate()).toBe(1);
  });
  it('adds up each day and ignores sales outside the period', () => {
    const r = periodRange('7d', now);
    const at = (d: number, h: number) => new Date(2026, 11, d, h).toISOString();
    const s = byDay([{ at: at(6, 9), total: 500 }, { at: at(6, 18), total: 1500 }, { at: at(1, 12), total: 200 }, { at: at(20, 12), total: 999 }], r.days);
    expect(s.amount.at(-1)).toBe(2000);
    expect(s.count.at(-1)).toBe(2);
    expect(s.amount.reduce((a, b) => a + b, 0)).toBe(2200);
  });
});

describe('smooth lines', () => {
  it('pass through every point and stay flat where the data is flat', () => {
    const d = smoothPath([{ x: 0, y: 10 }, { x: 10, y: 10 }, { x: 20, y: 0 }]);
    expect(d.startsWith('M0.0,10.0')).toBe(true);
    expect(d).toContain('10.0,10.0');
    expect(d.endsWith('20.0,0.0')).toBe(true);
  });
});
