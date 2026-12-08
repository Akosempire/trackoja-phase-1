// The landing page header. At the top it sits flat across the page; once you
// scroll it lifts into a floating island. A soft pill slides under whichever
// link you point at, and rests on the section you're reading. On phones the
// menu opens as a full screen with big links.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from '../../routes/nav';
import { BrandMark } from '../../components/BrandMark';
import { APP_NAME } from '../../config/brand';
import { NAV_LINKS } from './landingContent';

const Arrow = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 8h10M9 4l4 4-4 4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
);

function Go({ href, className, onClick, children, current, onPoint }: { href: string; className?: string; onClick?: () => void; children: ReactNode; current?: boolean; onPoint?: (el: HTMLElement) => void }) {
  const point = onPoint ? { onMouseEnter: (e: React.MouseEvent<HTMLElement>) => onPoint(e.currentTarget), onFocus: (e: React.FocusEvent<HTMLElement>) => onPoint(e.currentTarget) } : {};
  return href.startsWith('/')
    ? <Link to={href} className={className} onClick={onClick} {...point}>{children}</Link>
    : <a href={href} className={className} onClick={onClick} aria-current={current ? 'location' : undefined} {...point}>{children}</a>;
}

export function LandingNav({ scrolled, active }: { scrolled: boolean; active: string | null }) {
  const [open, setOpen] = useState(false);
  const navRef = useRef<HTMLElement>(null);
  const [pill, setPill] = useState<{ left: number; width: number; show: boolean }>({ left: 0, width: 0, show: false });

  const moveTo = (el: HTMLElement | null) => {
    const nav = navRef.current;
    if (!nav || !el) { setPill((p) => ({ ...p, show: false })); return; }
    const a = nav.getBoundingClientRect(), b = el.getBoundingClientRect();
    setPill({ left: b.left - a.left, width: b.width, show: true });
  };
  const rest = () => moveTo(active ? navRef.current?.querySelector<HTMLElement>(`a[href="${active}"]`) ?? null : null);
  // the pill follows the section you're reading
  useLayoutEffect(rest, [active, scrolled]);
  useEffect(() => { window.addEventListener('resize', rest); return () => window.removeEventListener('resize', rest); });

  // the phone menu: no page scroll behind it, Escape closes
  useEffect(() => {
    if (!open) return;
    const before = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => { document.body.style.overflow = before; window.removeEventListener('keydown', onKey); };
  }, [open]);

  return (
    <header className={`lp-header ${scrolled ? 'scrolled' : ''}`}>
      <div className="lp-wrap">
        <div className="lp-island flex items-center justify-between gap-4">
          <a href="#lp-top" className="group flex items-center gap-2.5 no-underline" aria-label={`${APP_NAME} home`}>
            <span className="transition duration-300 group-hover:-rotate-6 group-hover:scale-110"><BrandMark className="size-9" pulse /></span>
            <span className="text-[19px] font-semibold tracking-[-0.02em] text-[var(--lp-ink)]">{APP_NAME}</span>
          </a>

          <nav ref={navRef} className="lp-nav relative hidden lg:flex" aria-label="Primary" onMouseLeave={rest}>
            <span aria-hidden="true" className="lp-nav-pill" style={{ transform: `translateX(${pill.left}px)`, width: pill.width, opacity: pill.show ? 1 : 0 }} />
            {NAV_LINKS.map((l) => (
              <Go key={l.href} href={l.href} current={active === l.href} onPoint={moveTo}>
                {l.label}
                {l.href.startsWith('/') && <span className="lp-nav-tag">Try</span>}
              </Go>
            ))}
          </nav>

          <div className="hidden items-center gap-1 lg:flex">
            <Link to="/login" className="lp-signin">Sign in</Link>
            <Link to="/signup" className="lp-cta sm">Start free<span className="lp-cta-arrow"><Arrow /></span></Link>
          </div>

          <button type="button" className="lp-burger lg:hidden" aria-expanded={open} aria-controls="lp-menu" aria-label="Open menu" onClick={() => setOpen(true)}>
            <span /><span />
          </button>
        </div>
      </div>

      {open && (
        <div id="lp-menu" className="lp-sheet lg:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <div className="lp-wrap flex items-center justify-between py-3.5">
            <a href="#lp-top" onClick={() => setOpen(false)} className="flex items-center gap-2.5 no-underline" aria-label={`${APP_NAME} home`}>
              <BrandMark className="size-9" /><span className="text-[19px] font-semibold tracking-[-0.02em] text-[var(--lp-ink)]">{APP_NAME}</span>
            </a>
            <button type="button" className="lp-burger open" aria-label="Close menu" onClick={() => setOpen(false)} autoFocus><span /><span /></button>
          </div>
          <nav className="lp-wrap mt-6 flex flex-col" aria-label="Menu">
            {NAV_LINKS.map((l, i) => (
              <Go key={l.href} href={l.href} onClick={() => setOpen(false)} className="lp-sheet-link" current={active === l.href}>
                <span style={{ animationDelay: `${80 + i * 60}ms` }}>{l.label}</span>
                <span className="lp-sheet-arrow" style={{ animationDelay: `${80 + i * 60}ms` }}><Arrow /></span>
              </Go>
            ))}
          </nav>
          <div className="lp-wrap mt-auto pb-[max(20px,env(safe-area-inset-bottom))]">
            <p className="lp-label m-0 mb-3">Free to start · no card needed</p>
            <div className="flex gap-2">
              <Link to="/login" className="lp-ghost flex-1 justify-center" onClick={() => setOpen(false)}>Sign in</Link>
              <Link to="/signup" className="lp-cta flex-1 justify-between" onClick={() => setOpen(false)}>Start free<span className="lp-cta-arrow"><Arrow /></span></Link>
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
