import { useLocation, useNavigate } from 'react-router-dom';
import { Link, useCameFrom } from '../routes/nav';
import { ArrowLeftIcon } from './icons';

interface BackDestination { to: string; label: string }

function destination(pathname: string): BackDestination | null {
  if (pathname === '/more') return { to: '/dashboard', label: 'Back to dashboard' };
  if (['/inventory/products', '/sales', '/customers'].includes(pathname)) {
    return { to: '/dashboard', label: 'Back to dashboard' };
  }

  if (pathname === '/inventory/products/new' || pathname === '/inventory/products/bulk-import') {
    return { to: '/inventory/products', label: 'Back to products' };
  }
  if (/^\/inventory\/products\/[^/]+$/.test(pathname)) {
    return { to: '/inventory/products', label: 'Back to products' };
  }
  if (['/inventory/categories', '/inventory/stock', '/inventory/lots'].includes(pathname)) {
    return { to: '/inventory/products', label: 'Back to products' };
  }

  if (['/inventory/receive', '/inventory/suppliers', '/inventory/count', '/inventory/transfers', '/inventory/low-stock'].includes(pathname)) {
    return { to: '/inventory/restock', label: 'Back to restock' };
  }
  if (pathname === '/inventory/restock') return { to: '/more', label: 'Back to more' };
  const restockChild = pathname.match(/^\/inventory\/(suppliers|transfers|purchases)\/[^/]+$/);
  if (restockChild) {
    const parent = restockChild[1] === 'purchases' ? '/inventory/suppliers?tab=deliveries' : `/inventory/${restockChild[1]}`;
    return { to: parent, label: restockChild[1] === 'transfers' ? 'Back to transfers' : restockChild[1] === 'suppliers' ? 'Back to suppliers' : 'Back to deliveries' };
  }

  if (pathname === '/sales/history' || pathname === '/sales/checkout') {
    return { to: '/sales', label: 'Back to sales' };
  }
  if (/^\/sales\/[^/]+$/.test(pathname)) {
    return { to: '/sales/history', label: 'Back to sales history' };
  }

  if (pathname === '/customers/new') return { to: '/customers', label: 'Back to customers' };
  const customerEdit = pathname.match(/^\/customers\/([^/]+)\/edit$/);
  if (customerEdit) return { to: `/customers/${customerEdit[1]}`, label: 'Back to customer' };
  if (/^\/customers\/[^/]+$/.test(pathname)) return { to: '/customers', label: 'Back to customers' };
  if (/^\/devices\/[^/]+$/.test(pathname)) return { to: '/devices', label: 'Back to devices' };

  const moreRoutes = new Set([
    '/billing', '/devices', '/expenses', '/jobs', '/payments', '/pharmacy/expiry',
    '/reports', '/settings', '/staff', '/support', '/kitchen',
  ]);
  if (moreRoutes.has(pathname)) return { to: '/more', label: 'Back to more' };

  return null;
}

/** What to call a page in "Back to …" */
export function pageName(path: string): string | null {
  const p = path.split(/[?#]/)[0];
  const names: [RegExp, string][] = [
    [/^\/dashboard$/, 'dashboard'], [/^\/more$/, 'more'], [/^\/inventory\/products$/, 'products'],
    [/^\/inventory\/restock$/, 'restock'], [/^\/inventory\/receive$/, 'receive stock'], [/^\/inventory\/suppliers$/, 'suppliers'],
    [/^\/inventory\/suppliers\/[^/]+$/, 'supplier'], [/^\/inventory\/transfers$/, 'transfers'], [/^\/inventory\/low-stock$/, 'low stock'],
    [/^\/inventory\/count$/, 'stock count'], [/^\/inventory\/stock$/, 'stock'], [/^\/sales$/, 'sales'], [/^\/sales\/history$/, 'sales history'],
    [/^\/customers$/, 'customers'], [/^\/customers\/owing$/, 'who owes'], [/^\/customers\/[^/]+$/, 'customer'],
    [/^\/payments$/, 'payments'], [/^\/payments\/reconciliation$/, 'reconciliation'], [/^\/devices$/, 'devices'],
    [/^\/till$/, 'till'], [/^\/till\/history$/, 'till history'], [/^\/reports$/, 'reports'], [/^\/expenses$/, 'expenses'],
    [/^\/settings$/, 'settings'], [/^\/support$/, 'support'], [/^\/staff$/, 'staff'], [/^\/billing$/, 'billing'],
    [/^\/activity$/, 'activity'], [/^\/jobs$/, 'jobs'], [/^\/pharmacy\/expiry$/, 'expiry alerts'], [/^\/kitchen$/, 'kitchen'],
  ];
  return names.find(([r]) => r.test(p))?.[1] ?? null;
}

/**
 * Back for secondary merchant screens: a step back to the page you came from
 * when you opened this one inside the app, otherwise its usual parent.
 */
export function RouteBackBar() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const cameFrom = useCameFrom();
  const parent = destination(pathname);
  const fromName = cameFrom ? pageName(cameFrom) : null;
  const back = cameFrom && cameFrom.split(/[?#]/)[0] !== pathname
    ? { to: cameFrom, label: fromName ? `Back to ${fromName}` : 'Back', step: true }
    : parent ? { ...parent, step: false } : null;
  if (!back || !parent) return null;
  const wide = pathname === '/sales/checkout';
  // Form-width screens (receipt, product and customer forms) align the link to their narrower column.
  const productForm = /^\/inventory\/products\/[^/]+$/.test(pathname) && pathname !== '/inventory/products/bulk-import';
  const narrow = /^\/sales\/(?!history$|checkout$)[^/]+$/.test(pathname)
    || pathname === '/customers/new' || /^\/customers\/[^/]+\/edit$/.test(pathname);

  return (
    <nav className={`tl-back mx-auto w-full px-4 pt-4 sm:px-6 lg:px-8 lg:pt-6 ${wide ? 'max-w-[1440px]' : productForm ? 'max-w-[1040px]' : narrow ? 'max-w-[760px]' : 'max-w-[1120px]'}`} aria-label="Back navigation">
      <Link className="tl-back-link tap inline-flex items-center gap-1.5 text-[13px] font-medium text-ink-2 no-underline hover:text-ink" to={back.to}
        onClick={(e) => { if (back.step && !e.metaKey && !e.ctrlKey) { e.preventDefault(); navigate(-1); } }}>
        <ArrowLeftIcon width={16} height={16} />
        <span>{back.label}</span>
      </Link>
    </nav>
  );
}
