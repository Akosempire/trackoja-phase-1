import { Outlet, useNavigate } from 'react-router-dom';
import { AuthService } from '../services/auth.service';
import { BottomNav } from './BottomNav';
import { SideNav } from './SideNav';
import { OfflineBanner } from './OfflineBanner';
import { DeveloperModeBanner } from './DeveloperModeBanner';
import { useAuth } from '../contexts/AuthContext';
import { BusinessProvider } from '../contexts/BusinessContext';
import { Suspense, useEffect, useState } from 'react';
import { PageLoader } from './ui/PageLoader';
import { Tour } from './Tour';
import { prefetchPages } from '../utils/prefetch-pages';
import { SettingsIcon, SupportIcon } from './icons';
import { TopBar, Crumb, circleButton } from './shell/TopBar';
import { AccountMenu } from './shell/AccountMenu';
import { MerchantRail } from './MerchantRail';
import { StoreSwitcher } from './StoreSwitcher';
import { MerchantCommandSearch } from './MerchantCommandSearch';
import { ThemeToggle } from './ThemeToggle';
import { Drawer } from './ui/Drawer';
import { RouteBackBar } from './RouteBackBar';
import { useToast } from './ui/Toast';
import { useUsageBeat } from '../hooks/useUsageBeat';
import { AccessGate } from './access/AccessGate';

/**
 * The merchant workspace shell.
 *
 * The platform console deliberately does not render inside this: a platform
 * operator has no store, so the store switcher, merchant sidebar and bottom tabs
 * are meaningless there. `PlatformLayout` is a sibling of this shell rather than
 * a child, which is why there is no platform branch here.
 */
export function AppLayout() {
  const navigate = useNavigate();
  const { profile, user } = useAuth();
  const toast = useToast();
  const [menuOpen, setMenuOpen] = useState(false);
  // once signed in, fetch the other screens in the background so moving around is instant
  useEffect(() => { prefetchPages(); }, []);
  const [loggingOut, setLoggingOut] = useState(false);
  const displayName = profile?.firstName ? `${profile.firstName}${profile.lastName ? ' ' + profile.lastName : ''}` : profile?.email?.split('@')[0] ?? 'Account';
  // time in the app by screen (Platform → Usage); platform staff aren't counted
  useUsageBeat(profile?.currentStoreId, Boolean(profile?.currentStoreId) && !profile?.isPlatformAdmin);

  const handleLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    const toastId = toast.loading('Signing out…', { dedupeKey: 'merchant-logout' });
    try {
      await AuthService.logout();
      toast.dismiss(toastId);
      navigate('/login', { replace: true });
    } catch (cause) {
      toast.update(toastId, {
        variant: 'error',
        message: "Couldn't sign out",
        description: 'Check your connection and try again.',
      });
      setLoggingOut(false);
    }
  };

  return (
    <BusinessProvider>
    <div className="tl-shell flex min-h-dvh flex-col bg-canvas text-ink">
      <a className="skip-link" href="#main-content">Skip to content</a>

      <TopBar
        home="/dashboard"
        onMenu={() => setMenuOpen(true)}
        menuOpen={menuOpen}
        menuControls="mobile-navigation"
        crumbs={[
          <Crumb key="who">{displayName}</Crumb>,
          <StoreSwitcher key="branch" crumb />,
        ]}
        right={<>
          <div className="tl-topbar-search hidden w-56 md:block"><MerchantCommandSearch /></div>
          <div className="search-compact md:hidden"><MerchantCommandSearch /></div>
          <ThemeToggle className={circleButton} />
          <AccountMenu onLogout={handleLogout} loggingOut={loggingOut} links={[
            ...(profile?.isPlatformAdmin ? [{ to: '/platform', label: 'Platform', icon: SettingsIcon }] : []),
            { to: '/support', label: 'Help and support', icon: SupportIcon },
          ]} />
        </>}
      />

      <Drawer
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        id="mobile-navigation"
        label="Navigation"
        closeAtDesktop
      >
        {menuOpen && <SideNav mobile onClose={() => setMenuOpen(false)} onLogout={handleLogout} />}
      </Drawer>

      <div className="flex min-w-0 flex-1">
        <MerchantRail />
        <div className="tl-main flex min-w-0 flex-1 flex-col">
          <DeveloperModeBanner />
          <OfflineBanner />
          <main className="tl-content min-w-0 flex-1" id="main-content" tabIndex={-1}>
            <RouteBackBar />
            {/* Only the page area waits while a screen loads; the bar and rail stay put */}
            <Suspense fallback={<PageLoader />}>
              <AccessGate><Outlet /></AccessGate>
            </Suspense>
          </main>
          <BottomNav />
          {user && <Tour userId={user.id} />}
        </div>
      </div>
    </div>
    </BusinessProvider>
  );
}
