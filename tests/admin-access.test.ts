import { describe, expect, it } from 'vitest';
import { accessOf, since } from '../src/pages/admin/adminUi';

const now = Date.parse('2026-12-08T12:00:00Z');
const day = (n: number) => new Date(now + n * 86_400_000).toISOString();

describe('admin access words', () => {
  it('says a trial whose date has passed has ended, not that it is on trial', () => {
    expect(accessOf('trialing', day(-22), null, now)).toMatchObject({ key: 'trial_ended', label: 'Trial ended', detail: 'Ended 22 days ago' });
    expect(accessOf('trialing', day(3), null, now)).toMatchObject({ key: 'trial', label: 'On trial', detail: 'Ends in 3 days' });
    expect(accessOf('trialing', day(0.5), null, now).detail).toBe('Ends tomorrow');
  });
  it('names paying, late, expired and suspended businesses', () => {
    expect(accessOf('active', null, day(40), now)).toMatchObject({ key: 'paying', detail: 'Paid until 17 Jan 2027' });
    expect(accessOf('active', null, day(5), now).detail).toBe('Renews in 5 days');
    expect(accessOf('active', null, day(-2), now).key).toBe('expired');
    expect(accessOf('past_due', null, null, now).label).toBe('Payment late');
    expect(accessOf('suspended', null, null, now).label).toBe('Suspended');
    expect(accessOf(null, null, null, now).label).toBe('No plan');
  });
  it('says how long ago, in words that follow "Last sale"', () => {
    expect(since(null, 'No sales yet', now)).toBe('No sales yet');
    expect(since(new Date(now - 60_000).toISOString(), '', now)).toBe('just now');
    expect(since(new Date(now - 3 * 3_600_000).toISOString(), '', now)).toBe('3h ago');
    expect(since(day(-1.2), '', now)).toBe('yesterday');
    expect(since(day(-9), '', now)).toBe('9 days ago');
  });
});
