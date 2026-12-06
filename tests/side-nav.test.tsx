// @vitest-environment jsdom
// The side nav: groups by job, live badges, F2 to sell, account menu, folding to icons
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { navigationGroup } from '../src/utils/merchant-experience';

const state = vi.hoisted(() => ({ scan: vi.fn(), badges: {} as Record<string, unknown> }));
const Icon = () => null;
vi.mock('../src/hooks/useAppNav', () => ({
  useAppNav: () => ({
    allItems: [
      { to: '/dashboard', label: 'Home', icon: Icon, group: 'Sell', end: true },
      { to: '/sales/checkout', label: 'Sell', icon: Icon, group: 'Sell' },
      { to: '/till', label: 'Till', icon: Icon, group: 'Sell' },
      { to: '/inventory/products', label: 'Products', icon: Icon, group: 'Stock' },
      { to: '/inventory/restock', label: 'Restock', icon: Icon, group: 'Stock' },
      { to: '/payments', label: 'Customer payments', icon: Icon, group: 'Money' },
      { to: '/inventory/stock', label: 'Stock', icon: Icon, group: 'Stock' },
      { to: '/settings', label: 'Settings', icon: Icon, group: 'Team and setup' },
      { to: '/devices', label: 'Devices', icon: Icon, group: 'Team and setup' },
      { to: '/billing', label: 'Subscription', icon: Icon, group: 'Team and setup' },
      { to: '/support', label: 'Support', icon: Icon, group: 'Team and setup' },
      { to: '/more', label: 'More', icon: Icon },
    ],
    handleScan: state.scan, canScan: true, primaryAction: { label: 'Scan', route: '/sales/checkout?scan=1', scan: true },
    sellAction: { label: 'Sell', route: '/sales/checkout' },
  }),
}));
vi.mock('../src/hooks/useNavBadges', () => ({ useNavBadges: () => state.badges }));
vi.mock('../src/components/StoreSwitcher', () => ({ StoreSwitcher: () => <div>Ikeja branch</div> }));
vi.mock('../src/contexts/AuthContext', () => ({ useAuth: () => ({ profile: { firstName: 'Ada', lastName: 'Obi', email: 'ada@example.com', isPlatformAdmin: false } }) }));

import { SideNav } from '../src/components/SideNav';

let root: Root; let host: HTMLDivElement;
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
beforeEach(() => { localStorage.clear(); state.badges = {}; state.scan.mockReset(); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });
function Where() { return <p data-testid="where">{useLocation().pathname}</p>; }
const mount = async (mobile = false) => { await act(async () => root.render(<MemoryRouter><SideNav onLogout={() => {}} mobile={mobile} /><Routes><Route path="*" element={<Where />} /></Routes></MemoryRouter>)); };
const text = () => host.textContent ?? '';

describe('side nav', () => {
  it('groups pages by job: Sell, Stock, Money, Team and setup', async () => {
    await mount();
    const headings = Array.from(host.querySelectorAll('nav p')).map((p) => p.textContent);
    expect(headings).toEqual(['Sell', 'Stock', 'Money', 'Team and setup']);
    expect(host.querySelector('a[href="/more"]')).toBeNull();
  });

  it('routes land in the right group', () => {
    expect(navigationGroup('/inventory/products')).toBe('Stock');
    expect(navigationGroup('/customers')).toBe('Sell');
    expect(navigationGroup('/till')).toBe('Sell');
    expect(navigationGroup('/reports')).toBe('Money');
    expect(navigationGroup('/expenses')).toBe('Money');
    expect(navigationGroup('/staff')).toBe('Team and setup');
  });

  it('shows live counts and dots, with words for screen readers', async () => {
    state.badges = { '/inventory/restock': { count: 3, tone: 'warn', label: '3 running low or out of stock' }, '/till': { tone: 'success', label: 'Till is open' } };
    await mount();
    expect(host.querySelector('a[href="/inventory/restock"]')!.getAttribute('aria-label')).toBe('Restock, 3 running low or out of stock');
    expect(host.querySelector('a[href="/inventory/restock"]')!.textContent).toContain('3');
    expect(host.querySelector('a[href="/till"]')!.getAttribute('aria-label')).toBe('Till, Till is open');
  });

  it('on a computer the main button sells (F2), without opening the camera', async () => {
    await mount();
    const button = host.querySelector('button[data-tour="scan"]')!;
    expect(button.textContent).toContain('Sell');
    expect(button.textContent).toContain('F2');
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2' })); });
    expect(host.querySelector('[data-testid="where"]')!.textContent).toBe('/sales/checkout');
    expect(state.scan).not.toHaveBeenCalled();
  });

  it('leaves out what has a home elsewhere: Sell, Change stock, Devices, Subscription, Support', async () => {
    await mount();
    for (const to of ['/sales/checkout', '/inventory/stock', '/devices', '/billing', '/support', '/more']) expect(host.querySelector(`nav a[href="${to}"]`)).toBeNull();
    expect(host.querySelector('nav a[href="/settings"]')).toBeTruthy();
  });

  it('Support is in the account menu', async () => {
    await mount();
    await act(async () => (host.querySelector('button[aria-label="Account: Ada Obi"]') as HTMLButtonElement).click());
    expect(host.querySelector('[role="dialog"] a[href="/support"]')!.textContent).toBe('Help and support');
  });

  it('in the phone menu the main button keeps the camera scan', async () => {
    await mount(true);
    await act(async () => (host.querySelector('button[data-tour="scan"]') as HTMLButtonElement).click());
    expect(state.scan).toHaveBeenCalledTimes(1);
  });

  it('sign out and light/dark sit beside your name; the menu holds appearance and text size', async () => {
    await mount();
    const account = host.querySelector('button[aria-label="Account: Ada Obi"]') as HTMLButtonElement;
    await act(async () => account.click());
    const menu = host.querySelector('[role="dialog"][aria-label="Account"]')!;
    expect(menu.textContent).toContain('Appearance');
    expect(menu.textContent).toContain('Text size');
    expect(host.querySelector('button[aria-label="Sign out"]')).toBeTruthy();
    expect(host.querySelector('button[aria-label="Switch to dark mode"], button[aria-label="Switch to light mode"]')).toBeTruthy();
    const dark = Array.from(menu.querySelectorAll('button')).find((b) => b.textContent === 'Dark')!;
    await act(async () => dark.click());
    expect(localStorage.getItem('trackoja-theme')).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('folds to icons and remembers it', async () => {
    await mount();
    const fold = host.querySelector('button[aria-label="Collapse navigation"]') as HTMLButtonElement;
    await act(async () => fold.click());
    expect(localStorage.getItem('trackoja-sidebar-collapsed')).toBe('true');
    expect(host.querySelector('nav p')).toBeNull();
    expect(host.querySelector('a[href="/till"]')!.getAttribute('title')).toBe('Till');
  });

  it('on a phone there is no fold button and no shortcut hint', async () => {
    await mount(true);
    expect(host.querySelector('button[aria-label="Collapse navigation"]')).toBeNull();
    expect(text()).not.toContain('F2');
    expect(host.querySelector('button[aria-label="Close navigation"]')).toBeTruthy();
  });
});
