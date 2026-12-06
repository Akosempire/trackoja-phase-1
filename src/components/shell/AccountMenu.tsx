// Your initials at the top right: opens appearance, text size, extra links
// (Platform, Help) and Sign out. Shared by the shop app and the platform console.
import { useEffect, useRef, useState, type ComponentType, type SVGProps } from 'react';
import { NavLink } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { LogoutIcon, MoonIcon, SunIcon } from '../icons';
import { readTheme, saveTheme, type ThemePreference } from '../ThemeSelect';
import { readTextSize, saveTextSize, TEXT_SIZES, type TextSize } from '../TextSizeSelect';
import { cn } from '../kit';

export interface AccountLink { to: string; label: string; icon: ComponentType<SVGProps<SVGSVGElement> & { width?: number; height?: number }> }

export function AccountMenu({ onLogout, links = [], loggingOut = false }: { onLogout: () => void; links?: AccountLink[]; loggingOut?: boolean }) {
  const { profile } = useAuth();
  const [open, setOpen] = useState(false);
  const [theme, setTheme] = useState<ThemePreference>(readTheme);
  const [size, setSize] = useState<TextSize>(readTextSize);
  const box = useRef<HTMLDivElement>(null);
  const initials = profile
    ? (((profile.firstName?.[0] ?? '') + (profile.lastName?.[0] ?? '')) || (profile.email?.[0] ?? '?')).toUpperCase()
    : '?';
  const displayName = profile?.firstName ? `${profile.firstName}${profile.lastName ? ' ' + profile.lastName : ''}` : profile?.email?.split('@')[0] ?? 'Account';

  useEffect(() => {
    if (!open) return;
    setTheme(readTheme()); setSize(readTextSize());
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);

  const segment = (active: boolean) => cn('flex min-h-8 flex-1 items-center justify-center gap-1 rounded-[5px] px-2 text-[12px] font-medium', active ? 'bg-surface text-ink shadow-[0_0_0_1px_var(--color-border-control)]' : 'text-ink-2 hover:text-ink');
  const item = 'flex min-h-9 w-full items-center gap-2.5 rounded-md px-2 text-left text-[13px] text-ink no-underline hover:bg-hover';

  return (
    <div ref={box} className="relative">
      <button type="button" onClick={() => setOpen(!open)} aria-haspopup="dialog" aria-expanded={open} aria-label={`Account: ${displayName}`}
        className="inline-flex size-8 items-center justify-center rounded-full border border-line-strong bg-tray font-mono text-[11px] font-medium text-ink-2 hover:text-ink">
        {initials}
      </button>
      {open && (
        <div role="dialog" aria-label="Account" className="absolute right-0 top-full z-50 mt-2 w-64 rounded-lg border border-line bg-surface p-2 shadow-pop">
          <div className="px-2 pb-2 pt-1">
            <p className="m-0 truncate text-[13px] font-medium text-ink">{displayName}</p>
            <p className="m-0 truncate text-[12px] text-ink-3">{profile?.email}</p>
          </div>
          <div className="border-t border-line px-1 pt-2.5">
            <p className="label-mono m-0 mb-1.5 px-1" id="acct-theme">Theme</p>
            <div className="flex gap-1 rounded-md bg-tray p-0.5" role="radiogroup" aria-labelledby="acct-theme">
              {([['light', 'Light', SunIcon], ['dark', 'Dark', MoonIcon], ['system', 'Auto', null]] as const).map(([value, label, Icon]) => (
                <button key={value} type="button" role="radio" aria-checked={theme === value} className={segment(theme === value)}
                  onClick={() => { setTheme(value); saveTheme(value); }}>
                  {Icon && <Icon width={13} height={13} />}{label}
                </button>
              ))}
            </div>
            <p className="label-mono m-0 mb-1.5 mt-3 px-1" id="acct-size">Text size</p>
            <div className="flex gap-1 rounded-md bg-tray p-0.5" role="radiogroup" aria-labelledby="acct-size">
              {TEXT_SIZES.map((o) => (
                <button key={o.value} type="button" role="radio" aria-checked={size === o.value} className={segment(size === o.value)} style={{ fontSize: `${12 * o.zoom}px` }}
                  onClick={() => { setSize(o.value); saveTextSize(o.value); }}>
                  {o.label}
                </button>
              ))}
            </div>
          </div>
          <div className="mt-2.5 border-t border-line pt-1.5">
            {links.map((link) => (
              <NavLink key={link.to} to={link.to} onClick={() => setOpen(false)} className={item}>
                <link.icon width={15} height={15} className="text-ink-3" />{link.label}
              </NavLink>
            ))}
            <button type="button" onClick={() => { setOpen(false); onLogout(); }} disabled={loggingOut} className={item}>
              <LogoutIcon width={15} height={15} className="text-ink-3" />{loggingOut ? 'Signing out…' : 'Sign out'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
