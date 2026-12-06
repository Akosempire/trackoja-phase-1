// Sales hour by hour for the home screen
import { describe, expect, it } from 'vitest';
import { byHour, chartHours, hourLabel, hourRange, percentChange, runningTotal, shortNaira } from '../src/utils/hourly';

const at = (h: number, m = 0) => { const d = new Date(2026, 11, 6, h, m); return d.toISOString(); };

describe('hourly sales', () => {
  it('buckets sales by local hour', () => {
    const b = byHour([{ at: at(9, 5), total: 1500 }, { at: at(9, 40), total: 500 }, { at: at(17), total: 3000 }]);
    expect(b[9]).toEqual({ hour: 9, amount: 2000, count: 2 });
    expect(b[17].amount).toBe(3000);
    expect(b.reduce((a, x) => a + x.count, 0)).toBe(3);
  });

  it('running totals add up through the day', () => {
    const r = runningTotal(byHour([{ at: at(8), total: 100 }, { at: at(10), total: 50 }]));
    expect(r[7]).toBe(0); expect(r[8]).toBe(100); expect(r[9]).toBe(100); expect(r[23]).toBe(150);
  });

  it('draws from the first sale (8am at the latest) to now or yesterday\'s last sale (6pm at least)', () => {
    const today = byHour([{ at: at(7), total: 1 }]);
    const yesterday = byHour([{ at: at(20), total: 1 }]);
    const hours = chartHours(today, yesterday, 13);
    expect(hours[0]).toBe(7);
    expect(hours.at(-1)).toBe(20);
    expect(chartHours(byHour([]), byHour([]), 10)).toEqual([8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]);
  });

  it('labels hours the way people say them', () => {
    expect(hourLabel(0)).toBe('12am'); expect(hourLabel(9)).toBe('9am'); expect(hourLabel(12)).toBe('12pm'); expect(hourLabel(15)).toBe('3pm');
    expect(hourRange(11)).toBe('11am–12pm');
  });

  it('compares with yesterday only when there was something yesterday', () => {
    expect(percentChange(150, 100)).toBe(50);
    expect(percentChange(80, 100)).toBe(-20);
    expect(percentChange(50, 0)).toBeNull();
    expect(percentChange(50, null)).toBeNull();
  });

  it('shortens naira for chart labels', () => {
    expect(shortNaira(950)).toBe('₦950'); expect(shortNaira(1500)).toBe('₦1.5k'); expect(shortNaira(19100)).toBe('₦19k'); expect(shortNaira(2_400_000)).toBe('₦2.4m');
  });
});
