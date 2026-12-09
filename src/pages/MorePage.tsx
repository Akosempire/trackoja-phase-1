import { startTour } from '../components/Tour';
import { useState, type ReactNode } from 'react';
import { Link, useNavigate } from '../routes/nav';
import { useAuth } from '../contexts/AuthContext';
import { useAppNav } from '../hooks/useAppNav';
import { NAV_GROUPS } from '../utils/merchant-experience';
import { AuthService } from '../services/auth.service';
import { InstallAppAction } from '../components/InstallAppAction';
import { ThemeSelect } from '../components/ThemeSelect';
import { TextSizeSelect } from '../components/TextSizeSelect';
import { StoreSwitcher } from '../components/StoreSwitcher';
import { MerchantCommandSearch } from '../components/MerchantCommandSearch';
import { useToast } from '../components/ui/Toast';
import { ChevronRightIcon, DownloadIcon, LogoutIcon, SettingsIcon, SupportIcon } from '../components/icons';
import { Page, PageHeader } from '../components/kit';

// On phones this is the whole menu (there is no top bar or menu button there):
// search, your branch, every page, how the app looks, help and sign out.
const row = 'flex min-h-[52px] w-full items-center gap-3 text-left text-sm text-ink no-underline';
const iconBox = 'inline-flex size-8 shrink-0 items-center justify-center rounded-md border border-line text-ink-2';

function Group({ label, children }: { label: string; children: ReactNode }) {
  const id = `more-${label.toLowerCase().replace(/\W+/g, '-')}`;
  return (
    <section aria-labelledby={id}>
      <h2 id={id} className="label-mono m-0 mb-2.5">{label}</h2>
      <div className="settings-panel [&>*]:py-1.5!">{children}</div>
    </section>
  );
}

export default function MorePage() {
  const navigate = useNavigate();
  const toast = useToast();
  const { profile } = useAuth();
  const { allItems } = useAppNav();
  const [busy, setBusy] = useState(false);
  const displayName = profile?.firstName ? `${profile.firstName}${profile.lastName ? ' ' + profile.lastName : ''}` : profile?.email?.split('@')[0] ?? 'Account';
  const initials = profile ? (((profile.firstName?.[0] ?? '') + (profile.lastName?.[0] ?? '')) || (profile.email?.[0] ?? '?')).toUpperCase() : '?';

  async function logout() {
    if (busy) return;
    setBusy(true);
    try { await AuthService.logout(); navigate('/login', { replace: true }); }
    catch { toast.error("Couldn't sign out. Check your connection and try again."); }
    finally { setBusy(false); }
  }

  return (
    <Page width="form">
      <PageHeader title="More" subtitle="Everything else in your shop" />
      <div className="flex flex-col gap-7">
        <div className="[&_.command-search-trigger]:h-11 [&_.command-search-trigger]:rounded-md"><MerchantCommandSearch /></div>

        <Group label="You">
          <div className="flex min-h-[60px] items-center gap-3">
            <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-full border border-line-strong bg-tray font-mono text-[11px] font-medium text-ink-2" aria-hidden="true">{initials}</span>
            <span className="min-w-0 flex-1 leading-tight">
              <span className="block truncate text-sm font-medium text-ink">{displayName}</span>
              <span className="block truncate text-[13px] text-ink-3">{profile?.email}</span>
            </span>
          </div>
          <div className="flex min-h-[52px] items-center justify-between gap-3">
            <span className="text-sm font-medium text-ink">Store</span>
            <StoreSwitcher crumb />
          </div>
        </Group>

        {NAV_GROUPS.map((group) => {
          const links = allItems.filter((item) => item.group === group && !['/dashboard', '/more'].includes(item.to));
          if (!links.length) return null;
          return (
            <Group key={group} label={group}>
              {links.map((item) => (
                <Link key={item.to} to={item.to} className={row}>
                  <span className={iconBox}><item.icon width={16} height={16} /></span>
                  <span className="min-w-0 flex-1 truncate font-medium">{item.label}</span>
                  <ChevronRightIcon width={16} height={16} className="shrink-0 text-ink-3" />
                </Link>
              ))}
            </Group>
          );
        })}

        <Group label="This device">
          <div className="flex min-h-[52px] items-center"><div className="w-full"><ThemeSelect /></div></div>
          <div className="flex min-h-[52px] items-center"><div className="w-full"><TextSizeSelect /></div></div>
          <InstallAppAction onlyWhenAvailable
            className={`${row} border-0 bg-transparent font-medium [&_.install-app-action-main]:gap-3`}
            label="Install TrackOja"
            icon={<span className={iconBox}><DownloadIcon width={16} height={16} /></span>} />
        </Group>

        <Group label="Help and account">
          {/* Support is usually in the lists above; only show it here when it isn't */}
          {!allItems.some((item) => item.to === '/support') && (
            <Link to="/support" className={row}>
              <span className={iconBox}><SupportIcon width={16} height={16} /></span>
              <span className="min-w-0 flex-1 font-medium">Help and support</span>
              <ChevronRightIcon width={16} height={16} className="shrink-0 text-ink-3" />
            </Link>
          )}
          <button type="button" className={`${row} border-0 bg-transparent font-medium`} onClick={startTour}>
            <span className={iconBox}><ChevronRightIcon width={16} height={16} /></span>
            <span className="min-w-0 flex-1">Take the tour</span>
          </button>
          {profile?.isPlatformAdmin && (
            <Link to="/admin" className={row}>
              <span className={iconBox}><SettingsIcon width={16} height={16} /></span>
              <span className="min-w-0 flex-1 font-medium">Admin console</span>
              <ChevronRightIcon width={16} height={16} className="shrink-0 text-ink-3" />
            </Link>
          )}
          <button type="button" className={`${row} border-0 bg-transparent font-medium text-danger disabled:opacity-60`} disabled={busy} onClick={() => void logout()}>
            <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-md border border-danger/30 bg-danger-soft text-danger"><LogoutIcon width={16} height={16} /></span>
            {busy ? 'Signing out…' : 'Sign out'}
          </button>
        </Group>
      </div>
    </Page>
  );
}
