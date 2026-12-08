// The side drawer that holds a detail or form page opened over another page
// (see routes/nav.tsx). Closing it is the same as pressing Back.
import { Suspense, useCallback, useEffect } from 'react';
import { Outlet, useNavigate } from 'react-router-dom';
import { Drawer } from './ui/Drawer';
import { PageLoader } from './ui/PageLoader';
import { announceDrawerClosed, InDrawerContext } from '../routes/nav';
import { CloseIcon } from './icons';
import { BusinessProvider } from '../contexts/BusinessContext';

export function DrawerRoute() {
  const navigate = useNavigate();
  const close = useCallback(() => navigate(-1), [navigate]);
  // the page underneath reloads what may have changed
  useEffect(() => () => { announceDrawerClosed(); }, []);
  return (
    <Drawer open onClose={close} label="Details" side="end">
      <div className="route-drawer flex h-full min-h-0 flex-col">
        <div className="flex h-12 shrink-0 items-center justify-end border-b border-line px-3">
          <button type="button" onClick={close} aria-label="Close" className="inline-flex size-9 items-center justify-center rounded-md text-ink-2 hover:bg-hover hover:text-ink">
            <CloseIcon width={18} height={18} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {/* the drawer sits outside the app shell, so it needs the business type (labels, units) itself */}
          <BusinessProvider>
            <InDrawerContext.Provider value>
              <Suspense fallback={<PageLoader />}><Outlet /></Suspense>
            </InDrawerContext.Provider>
          </BusinessProvider>
        </div>
      </div>
    </Drawer>
  );
}
