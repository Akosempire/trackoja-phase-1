// The shop app's icon rail on computers: the same pages as the menu, grouped,
// with Sell at the bottom (F2 starts a sale from any screen).
import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAppNav } from '../hooks/useAppNav';
import { useNavBadges } from '../hooks/useNavBadges';
import { NAV_GROUPS } from '../utils/merchant-experience';
import { SalesIcon, ScanIcon } from './icons';
import { Rail, railLabel, type RailItem } from './shell/Rail';
import { cn } from './kit';

/** Pages reached another way: selling is the Sell button, the rest live in Settings, Restock or the account menu */
const NOT_IN_RAIL = new Set(['/inventory/stock', '/devices', '/billing', '/support', '/more']);
export const SELL_SHORTCUT = 'F2';

export function MerchantRail() {
  const { allItems, handleScan, canScan, primaryAction, sellAction } = useAppNav();
  const navigate = useNavigate();
  const badges = useNavBadges();
  const action = sellAction ?? (primaryAction.route ? { label: primaryAction.label, route: primaryAction.route } : null);
  const run = () => { if (!action) return; if (action === sellAction) navigate(action.route); else handleScan(); };

  useEffect(() => {
    if (!action) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== SELL_SHORTCUT || e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault();
      run();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const hidden = (to: string) => NOT_IN_RAIL.has(to) || (action?.route.startsWith('/sales/checkout') && to === '/sales/checkout');
  const groups: RailItem[][] = NAV_GROUPS.map((group) => allItems
    .filter((item) => (item.group ?? 'Team and setup') === group && !hidden(item.to))
    .map((item) => ({ to: item.to, label: item.label, icon: item.icon, end: item.end, badge: badges[item.to], tour: `nav:${item.to}` })));

  return (
    <Rail groups={groups} footer={
      <button type="button" onClick={run} disabled={!action || (!sellAction && !canScan)} data-tour="scan"
        aria-label={action ? `${action.label} (${SELL_SHORTCUT})` : primaryAction.label} title={action ? `${action.label} · ${SELL_SHORTCUT}` : undefined}
        className="flex h-8 w-full items-center gap-3 whitespace-nowrap rounded-lg bg-brand px-2 text-[13px] font-medium text-white hover:bg-brand-hover disabled:opacity-50">
        {action !== sellAction && primaryAction.scan ? <ScanIcon width={16} height={16} className="shrink-0" /> : <SalesIcon width={16} height={16} className="shrink-0" />}
        <span className={cn('flex-1 text-left', railLabel)}>{action?.label ?? primaryAction.label}</span>
        <kbd className={cn('rounded-xs bg-white/20 px-1 font-mono text-[10px] text-white/90', railLabel)} aria-hidden="true">{SELL_SHORTCUT}</kbd>
      </button>
    } />
  );
}
