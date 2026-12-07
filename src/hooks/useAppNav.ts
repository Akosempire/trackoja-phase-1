import { mobileDestinations } from '../utils/navigation-layout';
import { checkRouteAccess } from '../config/routeAccess';
import { merchantPrimaryAction, navigationGroup, routeModule } from '../utils/merchant-experience';
import { useLocation } from 'react-router-dom';
import { useNavigate } from '../routes/nav';
import { usePermissions } from './usePermissions';
import { useBusinessContext } from '../contexts/BusinessContext';
import {
  HomeIcon, SalesIcon, ScanIcon, ReportsIcon,
  MoreIcon, ProductsIcon, CustomersIcon, StaffIcon,
  PaymentsIcon, SettingsIcon, KitchenIcon, ExpiryIcon, DevicesIcon, SubscriptionIcon, SupportIcon,
  StockIcon, RestockIcon, HistoryIcon, TillIcon, MoneyInIcon, ExpensesIcon,
} from '../components/icons';
import { getBusinessExperience, visibleNav, type NavIconName } from '../config/businessExperience';

export interface NavItem {
  to: string;
  label: string;
  icon: (props: { width?: number; height?: number }) => JSX.Element;
  end?: boolean;
  group?: string;
}

const ICONS: Record<NavIconName, (props: { width?: number; height?: number }) => JSX.Element> = {
  home: HomeIcon,
  sales: SalesIcon,
  products: ProductsIcon,
  customers: CustomersIcon,
  staff: StaffIcon,
  reports: ReportsIcon,
  payments: PaymentsIcon,
  settings: SettingsIcon,
  kitchen: KitchenIcon,
  expiry: ExpiryIcon,
  devices: DevicesIcon,
};

/** Each destination gets its own picture, so similar pages don't look alike */
function routeIcon(route: string) {
  const path = route.split('?')[0];
  if (path === '/inventory/stock') return StockIcon;
  if (path === '/inventory/restock' || path === '/inventory/receive') return RestockIcon;
  if (path === '/sales' || path === '/sales/history') return HistoryIcon;
  if (path === '/till') return TillIcon;
  if (path === '/payments') return MoneyInIcon;
  if (path === '/expenses') return ExpensesIcon;
  if (path === '/reports') return ReportsIcon;
  return null;
}

/**
 * Navigation is derived from the business experience, not hard-coded per role.
 *
 * Consequences worth knowing:
 *  - A tailor sees "Clients" and "Materials"; a fabric seller sees "Fabrics" and
 *    "Rolls"; a restaurant sees "Orders", "Menu" and "Preparation". Same routes,
 *    different words, because the terminology lives in the experience.
 *  - Items the server would refuse are hidden using each item's declared
 *    permission (a cashier has no reports:view, so Reports is not shown). Hiding
 *    is convenience only - every route and RPC re-checks permission server-side.
 *  - Only implemented items are rendered, so navigation never points at a
 *    workflow that does not exist (see missingCapabilities() for the work list).
 */
export function useAppNav() {
  const navigate = useNavigate();
  const { hasPermission, roleName, loading: permsLoading } = usePermissions();
  const { category, modules, loading: businessLoading } = useBusinessContext();
  const { pathname } = useLocation();

  const experience = getBusinessExperience(category, modules);

  const enabled = modules ?? experience.defaultModules;
  const allowed = (permission: string) => !permsLoading && !businessLoading && hasPermission(permission);
  const primaryAction = merchantPrimaryAction(category, enabled, allowed, pathname);

  // Keep public workspace navigation visible while permissions resolve. Do not
  // briefly expose restricted links during a store or role change.
  const permitted = visibleNav(experience).filter(
    (item) => (!item.permission || allowed(item.permission)) && (!routeModule(item.route) || enabled.includes(routeModule(item.route)!))
  );
  const canScan = Boolean(primaryAction.route);

  const navByKey = new Map<string, NavItem>();

  const allItems: NavItem[] = permitted.map((item) => {
    const navItem: NavItem = {
      to: item.route,
      label: item.key === 'checkout' ? 'Sell' : item.key === 'sales' && item.label === 'Sales' ? 'Sales history' : item.label,
      group: navigationGroup(item.route),
      icon: routeIcon(item.route) ?? ICONS[item.icon],
      end: item.route === '/dashboard' || item.route === '/sales',
    };
    navByKey.set(item.key, navItem);
    return navItem;
  });

  // Payment records are readable with sales:view; approval and refund controls
  // remain separately gated by sales:refund on the page and in the database.
  if (!navByKey.has('payments') && allowed('sales:view_all') && enabled.includes('sales')) {
    const payments = { to: '/payments', label: 'Customer payments', icon: MoneyInIcon, group: navigationGroup('/payments') };
    navByKey.set('payments', payments);
    allItems.push(payments);
  }
  // The till (open, cash in/out, close and end-of-day report) for anyone who sells
  if (allowed('sales:create') && enabled.includes('sales') && !allItems.some((i) => i.to === '/till')) {
    allItems.push({ to: '/till', label: 'Till', icon: TillIcon, group: navigationGroup('/till') });
  }
  const extras = [
    // every business that keeps customer records can reach them from the nav
    ...(enabled.includes('customers') ? [{ to: '/customers', label: `${experience.terminology.customer}s`, icon: CustomersIcon, permission: 'customer:view' }] : []),
    // deliveries, suppliers, stock counts, branch transfers and low stock
    ...(enabled.includes('inventory') ? [{ to: '/inventory/restock', label: 'Restock', icon: RestockIcon, permission: 'inventory:view' }] : []),
    { to: '/staff', label: 'Staff', icon: StaffIcon, permission: 'member:manage' },
    { to: '/devices', label: 'Devices', icon: DevicesIcon, permission: 'devices:view' },
    { to: '/settings', label: 'Settings', icon: SettingsIcon, permission: 'store:update' },
    { to: '/billing', label: 'Subscription', icon: SubscriptionIcon, permission: 'store:update' },
    { to: '/support', label: 'Support', icon: SupportIcon },
  ];
  extras.filter(item => !item.permission || allowed(item.permission)).forEach(item => {
    if (!allItems.some(existing => existing.to === item.to)) allItems.push({ ...item, group: navigationGroup(item.to) });
  });
  // the same rules the route guard uses, so no link leads to "You don't have
  // access". The dashboard link stays: without reports it opens their home screen.
  if (!permsLoading) for (let i = allItems.length - 1; i >= 0; i--) {
    if (allItems[i].to !== '/dashboard' && !checkRouteAccess(allItems[i].to, hasPermission, roleName).allowed) { navByKey.forEach((v, k) => { if (v === allItems[i]) navByKey.delete(k); }); allItems.splice(i, 1); }
  }
  allItems.push({ to: '/more', label: 'More', icon: MoreIcon });

  // The mobile bottom bar is deliberately small and chosen per business type:
  // a restaurant gets Orders and Preparation, a fabric seller gets Sales and Rolls.
  // A key whose item was filtered out by permission is simply skipped.
  const bottomItems = experience.bottomNav
    .map((key) => navByKey.get(key))
    .filter((item): item is NavItem => Boolean(item));

  // Overview and More anchor the bar; the two middle destinations follow the category.
  const mobileItems = mobileDestinations(bottomItems, allItems);
  const leftItems = mobileItems.slice(0, 2);
  const rightItems = mobileItems.slice(2, 4);

  const handleScan = () => { if (primaryAction.route) navigate(primaryAction.route); };

  // The side nav's main button: selling (no camera; a USB scanner works on the sell
  // screen anyway), or the business's own main action, e.g. New job for a tailor
  const sellAction = enabled.includes('sales') && allowed('sales:create') && primaryAction.label !== 'New job'
    ? { label: category === 'restaurant' ? 'New order' : 'Sell', route: '/sales/checkout' }
    : primaryAction.route ? { label: primaryAction.label, route: primaryAction.route } : null;

  return { leftItems, rightItems, allItems, handleScan, canScan, ScanIcon, experience, primaryAction, sellAction };
}
