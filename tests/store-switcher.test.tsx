// @vitest-environment jsdom
// The branch at the top of the side nav: a plain name with one branch, a switch with more
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ stores: [] as { id: string; name: string }[], setCurrent: vi.fn() }));
vi.mock('../src/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' }, profile: { currentStoreId: 's1' }, refreshProfile: async () => {} }) }));
vi.mock('../src/services/store.service', () => ({ StoreService: { getUserStores: async () => state.stores, setCurrentStore: state.setCurrent } }));
vi.mock('../src/utils/store-context', () => ({ StoreContextManager: { switchStore: () => {} } }));
import { StoreSwitcher } from '../src/components/StoreSwitcher';

let root: Root; let host: HTMLDivElement;
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
beforeEach(() => { state.setCurrent.mockReset().mockResolvedValue(undefined); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });

it('with one branch it only shows the name: nothing to open', async () => {
  state.stores = [{ id: 's1', name: 'Yaba shop' }];
  await act(async () => root.render(<StoreSwitcher />));
  expect(host.textContent).toBe('Yaba shop');
  expect(host.querySelector('button')).toBeNull();
});

it('with more branches it opens a list and switches', async () => {
  state.stores = [{ id: 's1', name: 'Ikeja branch' }, { id: 's2', name: 'Yaba branch' }];
  await act(async () => root.render(<StoreSwitcher />));
  const button = host.querySelector('button')!;
  expect(button.textContent).toContain('Switch branch · 2');
  await act(async () => button.click());
  const yaba = Array.from(host.querySelectorAll('[role="option"] button')).find((b) => b.textContent === 'Yaba branch') as HTMLButtonElement;
  await act(async () => yaba.click());
  expect(state.setCurrent).toHaveBeenCalledWith('u1', 's2');
});
