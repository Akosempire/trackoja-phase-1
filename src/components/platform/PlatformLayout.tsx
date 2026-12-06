import { platformUsesWideLayout } from '../../utils/navigation-layout';
import { useState } from 'react';
import { Link, Outlet, useNavigate, useLocation } from 'react-router-dom';
import { AuthService } from '../../services/auth.service';
import { DeveloperModeBanner } from '../DeveloperModeBanner';
import { OfflineBanner } from '../OfflineBanner';
import { PlatformSideNav } from './PlatformSideNav';
import { EnvironmentBadge } from './EnvironmentBadge';
import { usePlatform } from './PlatformContext';
import { CommandSearch } from '../CommandSearch';
import { ArrowLeftIcon, HomeIcon } from '../icons';
import { TopBar, Crumb, circleButton } from '../shell/TopBar';
import { Rail, type RailItem } from '../shell/Rail';
import { AccountMenu } from '../shell/AccountMenu';
import { ThemeToggle } from '../ThemeToggle';
import { PLATFORM_AREAS, PLATFORM_GROUPS, canSeeArea, platformAreaPath } from '../../config/platformAreas';
import { useToast } from '../ui/Toast';
import { Drawer } from '../ui/Drawer';
import { APP_NAME } from '../../config/brand';
import { cn } from '../kit';

/**
 * Shell for the Platform Owner dashboard.
 *
 * Deliberately separate from the merchant shell: a platform operator has no
 * store, so the store switcher, bottom tabs and merchant sidebar have no meaning
 * here. It mirrors the merchant shell's structure (white sidebar, grey canvas,
 * sticky top bar, modal drawer on small screens) so the two halves of the product
 * still read as one system.
 */
export function PlatformLayout() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const toast = useToast();
  const { access, environment } = usePlatform();
  const [menuOpen, setMenuOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const searchItems = access ? PLATFORM_AREAS.filter((area) => canSeeArea(area, access)).map((area) => ({
    id: `platform-${area.id}`,
    label: area.label,
    description: area.description,
    group: area.group ? 'Platform' : 'Overview',
    to: platformAreaPath(area),
  })) : [];

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    const toastId = toast.loading('Signing out…', { dedupeKey: 'platform-logout' });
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
  }

  const visible = access ? PLATFORM_AREAS.filter((area) => canSeeArea(area, access)) : [];
  const toItem = (area: (typeof PLATFORM_AREAS)[number]): RailItem => ({ to: platformAreaPath(area), label: area.label, icon: area.icon, end: area.path === '', title: area.description });
  const railGroups: RailItem[][] = [
    visible.filter((area) => !area.group).map(toItem),
    ...PLATFORM_GROUPS.map((group) => visible.filter((area) => area.group === group.id).map(toItem)),
  ];

  // Module width stays fixed while loading data or switching billing tabs.
  const wide = pathname === '/platform' || platformUsesWideLayout(pathname);

  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      <a className="skip-link" href="#platform-content">
        Skip to content
      </a>

      <TopBar
        home="/platform"
        onMenu={() => setMenuOpen(true)}
        menuOpen={menuOpen}
        menuControls="platform-navigation"
        crumbs={[<Crumb key="product" badge="Platform">{APP_NAME}</Crumb>]}
        right={<>
          <Link to="/dashboard" className="hidden h-[30px] items-center gap-1.5 rounded-full border border-brand-line bg-brand-soft px-3 text-[13px] text-ink no-underline hover:border-brand sm:inline-flex">
            <HomeIcon width={14} height={14} />Shop dashboard<ArrowLeftIcon width={12} height={12} className="rotate-180" />
          </Link>
          <div className="hidden w-52 md:block"><CommandSearch items={searchItems} label="Search platform" /></div>
          <div className="search-compact md:hidden"><CommandSearch items={searchItems} label="Search platform" /></div>
          <span className="hidden lg:inline-flex"><EnvironmentBadge environment={environment} /></span>
          <ThemeToggle className={circleButton} />
          <AccountMenu onLogout={() => void handleLogout()} loggingOut={loggingOut} />
        </>}
      />

      <Drawer
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        id="platform-navigation"
        label="Platform navigation"
        closeAtDesktop
      >
        {menuOpen && <PlatformSideNav mobile onClose={() => setMenuOpen(false)} onLogout={() => void handleLogout()} loggingOut={loggingOut} />}
      </Drawer>

      <div className="flex min-w-0 flex-1">
        <Rail label="Platform navigation" groups={railGroups} />
        <div className="flex min-w-0 flex-1 flex-col">
          <DeveloperModeBanner />
          <OfflineBanner />
          <main className="min-w-0 flex-1" id="platform-content" tabIndex={-1}>
            <div className={cn('mx-auto flex w-full min-w-0 flex-col gap-4 px-5 pb-16 pt-6 sm:px-6 lg:gap-6 lg:px-10 lg:pb-14 lg:pt-10', wide ? 'max-w-[1440px]' : 'max-w-[1200px]')}>
              <Outlet />
            </div>
          </main>
        </div>
      </div>
    </div>
  );
}
