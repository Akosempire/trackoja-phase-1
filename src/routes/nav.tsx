// Detail and form pages open in a side drawer over the page you came from, on
// computers. On phones, or when the address is opened directly, they're full
// pages. The drawer is a real address, so Back closes it, and Back again goes
// where you were before.
//
// Pages import Link and useNavigate from here instead of react-router-dom; both
// work the same, plus they open, keep or close the drawer as needed.
import { createContext, forwardRef, useCallback, useContext, useEffect, useRef } from 'react';
import {
  Link as RouterLink, useLocation, useNavigate as useRouterNavigate,
  type LinkProps, type Location, type NavigateOptions, type To,
} from 'react-router-dom';

/** Addresses that open in the drawer */
export const DRAWER_ROUTES: RegExp[] = [
  /^\/inventory\/products\/(new|[^/]+)$/,
  /^\/inventory\/suppliers\/[^/]+$/,
  /^\/inventory\/purchases\/[^/]+$/,
  /^\/inventory\/transfers\/[^/]+$/,
  /^\/customers\/(new|[^/]+)(\/edit)?$/,
  /^\/sales\/(?!history$|checkout$)[^/]+$/,
  /^\/payments\/transactions\/[^/]+$/,
  /^\/devices\/[^/]+$/,
  /^\/till\/(?!history$)[^/]+$/,
  /^\/support\/messages\/[^/]+$/,
];

/** Pages that look like detail pages but aren't (lists and hubs) */
const NOT_DRAWER = new Set(['/inventory/products/bulk-import', '/customers/owing']);

export function isDrawerPath(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, '') || '/';
  return !NOT_DRAWER.has(path) && DRAWER_ROUTES.some((r) => r.test(path));
}

const pathOf = (to: To): string => (typeof to === 'string' ? to : to.pathname ?? '').split(/[?#]/)[0];

const isDesktop = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(min-width: 1024px)').matches;

interface DrawerState { background?: Location; from?: string }

/** Where Back goes: the page this one was opened from, when it was opened inside the app */
export function useCameFrom(): string | undefined {
  return (useLocation().state as DrawerState | null)?.from;
}

/** The page under the drawer, when this page is shown in one */
export function useDrawerBackground(): Location | undefined {
  return (useLocation().state as DrawerState | null)?.background;
}

/** True inside the drawer, so pages can drop their outer padding */
export const InDrawerContext = createContext(false);
export const useInDrawer = () => useContext(InDrawerContext);

/** Works out the state and history move for going to `to` from here */
function plan(to: To, location: Location, opts: { drawer?: boolean } = {}): { state?: DrawerState; back?: boolean } {
  const background = (location.state as DrawerState | null)?.background;
  const target = pathOf(to);
  // inside the drawer, going to the page underneath just closes the drawer
  if (background && target && target === background.pathname) return { back: true };
  if (target && isDrawerPath(target) && (opts.drawer || background || isDesktop())) {
    return { state: { background: background ?? location } };
  }
  return {};
}

const DRAWER_CLOSED = 'trackoja:drawer-closed';
export const announceDrawerClosed = () => window.dispatchEvent(new Event(DRAWER_CLOSED));

/** Runs `refresh` when a drawer over this page closes, so a list shows what was just changed */
export function useRefreshOnDrawerClose(refresh: () => unknown) {
  const latest = useRef(refresh);
  latest.current = refresh;
  useEffect(() => {
    const run = () => { void latest.current(); };
    window.addEventListener(DRAWER_CLOSED, run);
    return () => window.removeEventListener(DRAWER_CLOSED, run);
  }, []);
}

/** Leave this page: closes the drawer when it's in one, otherwise goes to `fallback` */
export function useLeave() {
  const navigate = useRouterNavigate();
  const inDrawer = useInDrawer();
  const location = useLocation();
  return useCallback((fallback: string) => {
    const fromPick = new URLSearchParams(location.search).get('pick') === '1';
    if (inDrawer || fromPick) navigate(-1); else navigate(fallback);
  }, [navigate, inDrawer, location.search]);
}

/** useNavigate that opens, keeps or closes the drawer */
export function useNavigate() {
  const navigate = useRouterNavigate();
  const location = useLocation();
  return useCallback((to: To | number, options: NavigateOptions & { drawer?: boolean } = {}) => {
    if (typeof to === 'number') { navigate(to); return; }
    const { drawer, ...rest } = options;
    const p = plan(to, location, { drawer });
    if (p.back) { navigate(-1); return; }
    const from = rest.replace ? (location.state as DrawerState | null)?.from : location.pathname + location.search;
    navigate(to, { ...rest, state: { ...(rest.state as object | undefined), from, ...p.state } });
  }, [navigate, location]);
}

/** Link that opens a detail page in the drawer on computers */
export const Link = forwardRef<HTMLAnchorElement, LinkProps>(function Link({ to, state, onClick, ...rest }, ref) {
  const location = useLocation();
  const navigate = useRouterNavigate();
  const from = location.pathname + location.search;
  return (
    <RouterLink
      ref={ref}
      to={to}
      state={{ ...(state as object | undefined), from }}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        if (rest.target && rest.target !== '_self') return;
        const p = plan(to, location);
        if (p.back) { event.preventDefault(); navigate(-1); return; }
        if (p.state) {
          event.preventDefault();
          navigate(to, { replace: rest.replace, state: { ...(state as object | undefined), from, ...p.state } });
        }
      }}
      {...rest}
    />
  );
});
