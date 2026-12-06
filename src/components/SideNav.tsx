import { useEffect, useRef, useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { useAppNav } from '../hooks/useAppNav';
import { useNavBadges, type NavBadge } from '../hooks/useNavBadges';
import { StoreSwitcher } from './StoreSwitcher';
import { ArrowLeftIcon, LogoutIcon, SupportIcon, MoonIcon, ScanIcon, SalesIcon, SettingsIcon, SidebarIcon, SunIcon } from './icons';
import { readTheme, saveTheme, type ThemePreference } from './ThemeSelect';
import { ThemeToggle } from './ThemeToggle';
import { readTextSize, saveTextSize, TEXT_SIZES, type TextSize } from './TextSizeSelect';
import { APP_MARK, APP_NAME } from '../config/brand';
import { NAV_GROUPS } from '../utils/merchant-experience';
import { cn } from './kit';

interface SideNavProps { onLogout: () => void; mobile?: boolean; onClose?: () => void; }

const COLLAPSED_KEY = 'trackoja-sidebar-collapsed';
/**
 * Kept off the side nav on purpose (still on the More page and in the bottom bar):
 *  - selling is the main button at the bottom, with F2
 *  - Change stock is a quick fix reached from Restock and from the sell screen
 *  - Devices and Subscription live in Settings; Support is in the account menu
 */
const NOT_IN_SIDE_NAV = new Set(['/inventory/stock', '/devices', '/billing', '/support', '/more']);
/** The key that starts a sale (or the main action) from anywhere on a computer */
export const SELL_SHORTCUT = 'F2';

function Badge({ badge, compact }: { badge: NavBadge; compact: boolean }) {
  const tone = badge.tone === 'warn' ? 'bg-warn text-white' : badge.tone === 'success' ? 'bg-success text-white' : 'bg-brand text-white';
  if (compact || badge.count === undefined) {
    return <span className={cn('size-2 shrink-0 rounded-full', tone.split(' ')[0], compact && 'absolute right-1.5 top-1.5 ring-2 ring-canvas')} aria-hidden="true" />;
  }
  return <span className={cn('ml-auto min-w-5 shrink-0 rounded-full px-1.5 text-center text-[11px] font-semibold leading-5 tabular-nums', tone)} aria-hidden="true">{badge.count > 99 ? '99+' : badge.count}</span>;
}

export function SideNav({ onLogout, mobile = false, onClose }: SideNavProps) {
  const { allItems, handleScan, canScan, primaryAction, sellAction } = useAppNav();
  const navigate = useNavigate();
  // on a computer the main button sells; in the phone menu it keeps the camera scan
  const action = !mobile && sellAction ? sellAction : primaryAction.route ? { label: primaryAction.label, route: primaryAction.route } : null;
  const runAction = () => { if (!action) return; if (action === sellAction) navigate(action.route); else handleScan(); };
  const hidden = (to: string) => NOT_IN_SIDE_NAV.has(to) || (action?.route.startsWith('/sales/checkout') && to === '/sales/checkout');
  const badges = useNavBadges();
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem(COLLAPSED_KEY) === 'true'; } catch { return false; }
  });
  const compact = collapsed && !mobile;
  const toggle = (next: boolean) => {
    setCollapsed(next);
    try { localStorage.setItem(COLLAPSED_KEY, String(next)); } catch { /* Session-only is fine. */ }
  };

  // F2 starts the main action from any screen (not while typing in a box)
  useEffect(() => {
    if (mobile || !action) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== SELL_SHORTCUT || e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault();
      runAction();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const linkClass = ({ isActive }: { isActive: boolean }) => cn(
    'tl-nav-link relative flex h-9 items-center gap-3 rounded-lg px-2.5 text-sm font-medium no-underline transition-colors',
    compact && 'size-10 justify-center px-0',
    isActive ? 'active bg-surface text-brand-ink shadow-card' : 'text-ink-2 hover:bg-surface hover:text-ink',
  );

  return (
    <aside
      aria-label="Workspace"
      className={cn('tl-side flex flex-col bg-canvas',
        mobile ? 'h-full w-full' : 'sticky top-0 hidden h-dvh shrink-0 border-r border-line lg:flex',
        !mobile && (compact ? 'w-[72px]' : 'w-64'))}
    >
      {mobile && (
        <div className="flex h-16 shrink-0 items-center gap-2.5 px-4">
          <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-brand text-[15px] font-bold text-white" aria-label={APP_NAME}>{APP_MARK}</span>
          <span className="flex-1 truncate text-[15px] font-semibold text-ink">{APP_NAME}</span>
          <button type="button" className="inline-flex size-9 items-center justify-center rounded-lg text-ink-2 hover:bg-hover" onClick={onClose} aria-label="Close navigation"><ArrowLeftIcon width={18} height={18} /></button>
        </div>
      )}
      {/* the branch, with the fold button beside it (above it when folded) */}
      <div className={cn('flex shrink-0 items-center gap-1.5 px-3 pb-3', !mobile && 'pt-3', compact && 'flex-col-reverse gap-2 px-0')}>
        <div className={cn('min-w-0', !compact && 'flex-1')}><StoreSwitcher compact={compact} /></div>
        {!mobile && (
          <button type="button" onClick={() => toggle(!collapsed)} aria-expanded={!compact} aria-label={compact ? 'Expand navigation' : 'Collapse navigation'}
            title={compact ? 'Expand navigation' : 'Collapse navigation'}
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-ink-3 hover:bg-hover hover:text-ink">
            <SidebarIcon width={17} height={17} />
          </button>
        )}
      </div>

      <nav className={cn('flex-1 overflow-y-auto pb-3', compact ? 'px-0' : 'px-3')} aria-label="Main navigation">
        {NAV_GROUPS.map((group, gi) => {
          const items = allItems.filter((item) => (item.group ?? 'Team and setup') === group && !hidden(item.to));
          if (items.length === 0) return null;
          return (
            <div key={group} className={cn(gi > 0 && 'mt-4', compact && gi > 0 && 'mx-4 mt-3 border-t border-line pt-3')}>
              {!compact && <p className="m-0 mb-1 px-2.5 text-[11px] font-semibold uppercase tracking-[.06em] text-ink-3">{group}</p>}
              <div className={cn('flex flex-col gap-0.5', compact && 'items-center')}>
                {items.map((item) => {
                  const badge = badges[item.to];
                  return (
                    <NavLink key={item.to} to={item.to} end={item.end} data-tour={`nav:${item.to}`}
                      aria-label={badge ? `${item.label}, ${badge.label}` : item.label}
                      title={compact ? (badge ? `${item.label} · ${badge.label}` : item.label) : badge?.label}
                      onClick={onClose} className={linkClass}>
                      <item.icon width={18} height={18} />
                      {!compact && <span className="min-w-0 flex-1 truncate">{item.label}</span>}
                      {badge && <Badge badge={badge} compact={compact} />}
                    </NavLink>
                  );
                })}
              </div>
            </div>
          );
        })}
      </nav>

      <div className={cn('shrink-0 border-t border-line p-3', compact && 'flex flex-col items-center px-0')}>
        <button
          type="button"
          aria-label={action ? (!mobile ? `${action.label} (${SELL_SHORTCUT})` : action.label) : primaryAction.label}
          title={compact && action ? `${action.label} · ${SELL_SHORTCUT}` : undefined}
          disabled={!action || (!sellAction && !canScan)}
          data-tour="scan"
          onClick={() => { runAction(); onClose?.(); }}
          className={cn('tl-nav-scan flex h-10 items-center justify-center gap-2 rounded-lg bg-brand text-sm font-semibold text-white transition-colors hover:bg-brand-hover disabled:opacity-50',
            compact ? 'size-10' : 'w-full')}
        >
          {action !== sellAction && primaryAction.scan ? <ScanIcon width={18} height={18} /> : <SalesIcon width={18} height={18} />}
          {!compact && <span>{action?.label ?? primaryAction.label}</span>}
          {!compact && !mobile && <kbd className="ml-1 rounded bg-white/20 px-1.5 py-px font-sans text-[11px] font-semibold text-white/90" aria-hidden="true">{SELL_SHORTCUT}</kbd>}
        </button>
        <AccountMenu compact={compact} mobile={mobile} onLogout={onLogout} onClose={onClose} />
      </div>
    </aside>
  );
}

/** Your name at the bottom: opens appearance, text size, Platform and sign out */
function AccountMenu({ compact, mobile, onLogout, onClose }: { compact: boolean; mobile: boolean; onLogout: () => void; onClose?: () => void }) {
  const { profile } = useAuth();
  const [open, setOpen] = useState(false);
  const [theme, setTheme] = useState<ThemePreference>(readTheme);
  const [size, setSize] = useState<TextSize>(readTextSize);
  const box = useRef<HTMLDivElement>(null);
  const initials = profile
    ? (((profile.firstName?.[0] ?? '') + (profile.lastName?.[0] ?? '')) || (profile.email?.[0] ?? '?')).toUpperCase()
    : '?';
  const displayName = profile?.firstName ? `${profile.firstName}${profile.lastName ? ' ' + profile.lastName : ''}` : profile?.email?.split('@')[0] ?? 'User';

  useEffect(() => {
    if (!open) return;
    setTheme(readTheme()); setSize(readTextSize());
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);

  const segment = (active: boolean) => cn('flex min-h-9 flex-1 items-center justify-center gap-1 rounded-md px-2 text-[12px] font-semibold', active ? 'bg-surface text-ink shadow-card' : 'text-ink-2 hover:text-ink');

  return (
    <div ref={box} className={cn('relative mt-3', compact ? '' : 'w-full')}>
      {/* your name opens the account menu; light/dark and sign out are always one tap away */}
      <div className={cn('flex items-center gap-1', compact && 'flex-col')}>
        <button type="button" onClick={() => setOpen(!open)} aria-haspopup="dialog" aria-expanded={open} aria-label={`Account: ${displayName}`}
          title={compact ? displayName : undefined}
          className={cn('flex min-w-0 items-center gap-2.5 rounded-lg text-left hover:bg-hover', compact ? 'size-10 justify-center' : 'flex-1 p-1.5')}>
          <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-tray text-xs font-semibold text-ink-2">{initials}</span>
          {!compact && (
            <span className="min-w-0 flex-1 leading-tight">
              <span className="block truncate text-[13px] font-semibold text-ink">{displayName}</span>
              <span className="block truncate text-xs text-ink-3">{profile?.email}</span>
            </span>
          )}
        </button>
        <ThemeToggle />
        <button type="button" onClick={onLogout} aria-label="Sign out" title="Sign out"
          className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-ink-2 hover:bg-hover hover:text-ink">
          <LogoutIcon width={17} height={17} />
        </button>
      </div>
      {open && (
        <div role="dialog" aria-label="Account" className={cn('absolute bottom-full z-50 mb-2 w-64 rounded-xl border border-line bg-surface p-3 shadow-lg', compact ? 'left-0' : mobile ? 'left-0 right-0 w-auto' : 'left-0')}>
          <p className="m-0 mb-1.5 text-[12px] font-semibold text-ink-2" id="acct-theme">Appearance</p>
          <div className="flex gap-1 rounded-lg bg-tray p-0.5" role="radiogroup" aria-labelledby="acct-theme">
            {([['light', 'Light', SunIcon], ['dark', 'Dark', MoonIcon], ['system', 'Auto', null]] as const).map(([value, label, Icon]) => (
              <button key={value} type="button" role="radio" aria-checked={theme === value} className={segment(theme === value)}
                onClick={() => { setTheme(value); saveTheme(value); }}>
                {Icon && <Icon width={14} height={14} />}{label}
              </button>
            ))}
          </div>
          <p className="m-0 mb-1.5 mt-3 text-[12px] font-semibold text-ink-2" id="acct-size">Text size</p>
          <div className="flex gap-1 rounded-lg bg-tray p-0.5" role="radiogroup" aria-labelledby="acct-size">
            {TEXT_SIZES.map((o) => (
              <button key={o.value} type="button" role="radio" aria-checked={size === o.value} className={segment(size === o.value)} style={{ fontSize: `${12 * o.zoom}px` }}
                onClick={() => { setSize(o.value); saveTextSize(o.value); }}>
                {o.label}
              </button>
            ))}
          </div>
          <div className="mt-3 border-t border-line pt-2">
            {profile?.isPlatformAdmin && (
              <NavLink to="/platform" onClick={() => { setOpen(false); onClose?.(); }} className="flex min-h-10 items-center gap-2.5 rounded-md px-2 text-[13px] font-medium text-ink no-underline hover:bg-subtle">
                <SettingsIcon width={16} height={16} />Platform
              </NavLink>
            )}
            <NavLink to="/support" onClick={() => { setOpen(false); onClose?.(); }} className="flex min-h-10 items-center gap-2.5 rounded-md px-2 text-[13px] font-medium text-ink no-underline hover:bg-subtle">
              <SupportIcon width={16} height={16} />Help and support
            </NavLink>
          </div>
        </div>
      )}
    </div>
  );
}
