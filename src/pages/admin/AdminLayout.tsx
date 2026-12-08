// The new platform console (/admin): four areas, nothing else. It uses the same
// shell as the shop app and the old console (TopBar + Rail, DESIGN.md), behind
// sign-in, the platform-admin flag and two-step sign-in (TwoStepGate).
import { useState } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { ArrowLeftIcon, BuildingIcon, HomeIcon, PlugIcon, SubscriptionIcon, SupportIcon, TrendIcon, PulseIcon } from '../../components/icons';
import { TopBar, Crumb, circleButton } from '../../components/shell/TopBar';
import { Rail, type RailItem } from '../../components/shell/Rail';
import { AccountMenu } from '../../components/shell/AccountMenu';
import { ThemeToggle } from '../../components/ThemeToggle';
import { OfflineBanner } from '../../components/OfflineBanner';
import { Drawer } from '../../components/ui/Drawer';
import { useToast } from '../../components/ui/Toast';
import { AuthService } from '../../services/auth.service';
import { APP_NAME } from '../../config/brand';
import { cn } from '../../components/kit';

export const ADMIN_AREAS: RailItem[] = [
  { to: '/admin', label: 'Overview', icon: HomeIcon, end: true },
  { to: '/admin/businesses', label: 'Businesses', icon: BuildingIcon },
  { to: '/admin/signups', label: 'Sign-ups', icon: TrendIcon },
  { to: '/admin/speed', label: 'Speed', icon: PulseIcon },
  { to: '/admin/billing', label: 'Billing and plans', icon: SubscriptionIcon },
  { to: '/admin/support', label: 'Support', icon: SupportIcon },
  { to: '/admin/integrations', label: 'Integrations', icon: PlugIcon },
];

export default function AdminLayout() {
  const navigate = useNavigate();
  const toast = useToast();
  const [menuOpen, setMenuOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  async function logout() {
    if (loggingOut) return;
    setLoggingOut(true);
    const id = toast.loading('Signing out…', { dedupeKey: 'admin-logout' });
    try { await AuthService.logout(); toast.dismiss(id); navigate('/login', { replace: true }); }
    catch { toast.update(id, { variant: 'error', message: 'Couldn’t sign out', description: 'Check your connection and try again.' }); setLoggingOut(false); }
  }

  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      <a className="skip-link" href="#admin-content">Skip to content</a>
      <TopBar
        home="/admin"
        onMenu={() => setMenuOpen(true)}
        menuOpen={menuOpen}
        menuControls="admin-navigation"
        crumbs={[<Crumb key="product" badge="Admin">{APP_NAME}</Crumb>]}
        right={<>
          <Link to="/dashboard" className="hidden h-[30px] items-center gap-1.5 rounded-full border border-brand-line bg-brand-soft px-3 text-[13px] text-ink no-underline hover:border-brand sm:inline-flex">
            <HomeIcon width={14} height={14} />Shop dashboard<ArrowLeftIcon width={12} height={12} className="rotate-180" />
          </Link>
          <ThemeToggle className={circleButton} />
          <AccountMenu onLogout={() => void logout()} loggingOut={loggingOut} />
        </>}
      />

      <Drawer open={menuOpen} onClose={() => setMenuOpen(false)} id="admin-navigation" label="Admin navigation" closeAtDesktop>
        {menuOpen && (
          <nav aria-label="Admin navigation" className="flex flex-col gap-1 p-3">
            {ADMIN_AREAS.map(({ to, label, icon: Icon, end }) => (
              <NavLink key={to} to={to} end={end} onClick={() => setMenuOpen(false)}
                className={({ isActive }) => cn('flex h-11 items-center gap-3 rounded-lg px-3 text-[14px] no-underline', isActive ? 'bg-tray text-ink' : 'text-ink-2 hover:bg-hover')}>
                <Icon width={18} height={18} />{label}
              </NavLink>
            ))}
            <button type="button" onClick={() => void logout()} className="mt-2 flex h-11 items-center rounded-lg border-t border-line px-3 text-left text-[14px] text-ink-2">Sign out</button>
          </nav>
        )}
      </Drawer>

      <div className="flex min-w-0 flex-1">
        <Rail label="Admin navigation" groups={[ADMIN_AREAS]} />
        <div className="flex min-w-0 flex-1 flex-col">
          <OfflineBanner />
          <main className="min-w-0 flex-1" id="admin-content" tabIndex={-1}><Outlet /></main>
        </div>
      </div>
    </div>
  );
}
