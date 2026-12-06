// The 48px bar across the top of both dashboards: the mark, then breadcrumb
// switchers ("Ada Obi / Ikeja branch"), then search, theme and account on the right.
import { Children, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { APP_MARK, APP_NAME } from '../../config/brand';
import { MenuIcon } from '../icons';

export function TopBar({ home, crumbs, right, onMenu, menuOpen, menuControls, className = 'flex' }: {
  home: string;
  crumbs: ReactNode[];
  right?: ReactNode;
  /** Phones and tablets: opens the full menu */
  onMenu?: () => void;
  menuOpen?: boolean;
  menuControls?: string;
  className?: string;
}) {
  return (
    <header className={`tl-header sticky top-0 z-40 h-12 shrink-0 items-center gap-1.5 border-b border-line bg-canvas px-2 sm:px-3 ${className}`}>
      {onMenu && (
        <button type="button" onClick={(e) => { e.currentTarget.focus(); onMenu(); }} aria-label="Open navigation" aria-expanded={menuOpen} aria-controls={menuControls}
          data-tour="menu" className="inline-flex size-9 shrink-0 items-center justify-center rounded-md text-ink-2 hover:bg-hover lg:hidden">
          <MenuIcon width={18} height={18} />
        </button>
      )}
      <Link to={home} aria-label={`${APP_NAME} home`} className="mr-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-brand font-mono text-[12px] font-medium text-white no-underline">
        {APP_MARK}
      </Link>
      {Children.toArray(crumbs).filter(Boolean).map((crumb, i) => (
        <span key={i} className={i > 0 ? 'hidden min-w-0 items-center sm:flex' : 'flex min-w-0 items-center'}>
          <span className="mx-0.5 select-none text-[16px] text-line-strong" aria-hidden="true">/</span>
          {crumb}
        </span>
      ))}
      <div className="ml-auto flex shrink-0 items-center gap-2">{right}</div>
    </header>
  );
}

/** A plain breadcrumb label with an optional mono badge ("Ada Obi  OWNER") */
export function Crumb({ children, badge }: { children: ReactNode; badge?: ReactNode }) {
  return (
    <span className="inline-flex h-[30px] min-w-0 items-center gap-1.5 rounded-md px-1.5 text-[13px] text-ink">
      <span className={badge ? 'min-w-0 truncate max-[400px]:hidden' : 'min-w-0 truncate'}>{children}</span>
      {badge && <span className="rounded-xs border border-warn/35 bg-warn-soft px-1 font-mono text-[10px] font-medium uppercase leading-4 tracking-[.06em] text-warn-ink">{badge}</span>}
    </span>
  );
}

/** Round 32px icon button for the right side of the bar */
export const circleButton = 'relative inline-flex size-8 shrink-0 items-center justify-center rounded-full border border-line-strong bg-transparent text-ink-2 hover:bg-hover hover:text-ink';
