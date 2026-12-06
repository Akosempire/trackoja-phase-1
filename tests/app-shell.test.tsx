// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { firstName: 'Ada', lastName: 'Obi', email: 'ada@example.com' } }),
}));

import { TopBar, Crumb } from '../src/components/shell/TopBar';
import { Rail } from '../src/components/shell/Rail';
import { AccountMenu } from '../src/components/shell/AccountMenu';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root | null = null;
let host: HTMLDivElement | null = null;

async function render(node: ReturnType<typeof createElement>) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root?.render(createElement(MemoryRouter, { initialEntries: ['/reports'] }, node)));
  return host;
}

afterEach(() => {
  if (root) act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

const Icon = () => createElement('svg');

describe('app shell', () => {
  it('top bar shows the breadcrumb and opens the menu on phones', async () => {
    const onMenu = vi.fn();
    const screen = await render(createElement(TopBar, { home: '/dashboard', onMenu, crumbs: [createElement(Crumb, { key: 'a' }, 'Ada Obi')] }));
    expect(screen.textContent).toContain('Ada Obi');
    const menu = screen.querySelector('button[aria-label="Open navigation"]') as HTMLButtonElement;
    await act(async () => menu.click());
    expect(onMenu).toHaveBeenCalled();
  });

  it('rail marks the current page and names badges for screen readers', async () => {
    const screen = await render(createElement(Rail, { groups: [[
      { to: '/dashboard', label: 'Overview', icon: Icon, end: true },
      { to: '/reports', label: 'Reports', icon: Icon, badge: { count: 3, label: '3 new' } },
    ]] }));
    const current = screen.querySelector('a[aria-current="page"]');
    expect(current?.getAttribute('aria-label')).toBe('Reports, 3 new');
  });

  it('account menu offers theme, text size and sign out', async () => {
    const onLogout = vi.fn();
    const screen = await render(createElement(AccountMenu, { onLogout }));
    await act(async () => (screen.querySelector('button[aria-label="Account: Ada Obi"]') as HTMLButtonElement).click());
    expect(screen.querySelector('[role="radiogroup"][aria-labelledby="acct-theme"]')).not.toBeNull();
    expect(screen.querySelector('[role="radiogroup"][aria-labelledby="acct-size"]')).not.toBeNull();
    const signOut = Array.from(screen.querySelectorAll('button')).find((b) => b.textContent === 'Sign out')!;
    await act(async () => signOut.click());
    expect(onLogout).toHaveBeenCalled();
  });
});
