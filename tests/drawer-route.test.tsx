// @vitest-environment jsdom
// Pages opened in the side drawer (Add product, a receipt) sit outside the app
// shell, so the drawer gives them the business type themselves.
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

vi.mock('../src/contexts/AuthContext', () => ({ useAuth: () => ({ profile: { currentOrgId: 'org-1' } }) }));
vi.mock('../src/config/supabase', () => ({
  supabase: { from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: { business_category: 'pharmacy', enabled_modules: ['inventory'] } }) }) }) }) },
}));
vi.mock('../src/components/ui/Drawer', () => ({ Drawer: ({ children }: { children: unknown }) => children }));

import { DrawerRoute } from '../src/components/DrawerRoute';
import { useBusinessContext } from '../src/contexts/BusinessContext';

function NeedsBusiness() {
  const { category } = useBusinessContext();
  return createElement('p', null, `business: ${category}`);
}

it('gives drawer pages the business type', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(createElement(MemoryRouter, { initialEntries: ['/inventory/products/new'] },
    createElement(Routes, null, createElement(Route, { element: createElement(DrawerRoute) },
      createElement(Route, { path: '/inventory/products/new', element: createElement(NeedsBusiness) }))))));
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  expect(host.textContent).toContain('business: pharmacy');
  act(() => root.unmount());
});
