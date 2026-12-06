// @vitest-environment jsdom
// One sales section: the period switch drives the chart and the small boxes under it
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ times: vi.fn(), refunds: vi.fn() }));
vi.mock('../src/services/report.service', () => ({ ReportService: { getSaleTimes: state.times } }));
vi.mock('../src/services/sale.service', () => ({ SaleService: { getRefundCount: state.refunds } }));
import { SalesPanel } from '../src/components/home/SalesPanel';

let root: Root; let host: HTMLDivElement;
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
beforeEach(() => {
  state.times.mockReset().mockResolvedValue([{ at: new Date().toISOString(), total: 4000 }, { at: new Date().toISOString(), total: 2000 }]);
  state.refunds.mockReset().mockResolvedValue(0);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });
const today = { revenue: 9000, count: 3, refunds: 1, before: { revenue: 6000, count: 2 }, hourly: null, hourlyYesterday: null };
const mount = () => act(async () => root.render(<SalesPanel storeId="s1" today={today} nowHour={14} updatedLabel="Updated 2:00 pm" refreshing={false} onRefresh={() => {}} />));

it('shows today first, with the small boxes under it for the same period', async () => {
  await mount();
  expect(host.querySelector('.home-hero')!.textContent).toContain('₦9,000');
  const boxes = host.querySelector('[aria-label="Figures, today"]')!.textContent!;
  expect(boxes).toContain('Sales made3');
  expect(boxes).toContain('Average sale₦3,000');
  expect(boxes).toContain('Refunds1');
  expect(host.querySelectorAll('[role="radio"]')).toHaveLength(4);
  expect(state.times).not.toHaveBeenCalled();
});

it('switching to 7 days loads that period and updates the boxes', async () => {
  await mount();
  const seven = Array.from(host.querySelectorAll('[role="radio"]')).find((b) => b.textContent === '7 days') as HTMLButtonElement;
  await act(async () => seven.click());
  expect(state.times).toHaveBeenCalledTimes(2);
  expect(host.querySelector('.home-hero')!.textContent).toContain('₦6,000');
  expect(host.querySelector('[aria-label="Figures, last 7 days"]')!.textContent).toContain('Sales made2');
});
