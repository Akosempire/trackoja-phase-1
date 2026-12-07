// The public landing page. Copy lives in landingContent.ts; prices come only
// from the published catalogue (SubscriptionService.getPublishedPlans()).
import { useBillingAvailability } from '../../hooks/useBillingAvailability';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Link } from '../../routes/nav';
import {
  ANNUAL_SAVINGS_LABEL,
  COMPANY_NAME,
  CONNECTED,
  CONTACT_EMAIL,
  FAQ,
  HERO_WORDS,
  MARQUEE,
  NAV_LINKS,
  SHOP_TYPES,
  SOCIAL_PROOF,
  STORY,
  WORKS,
  billingNote,
  formatNaira,
  monthsFree,
  priceFor,
  toPricingPlans,
  visiblePricingFeatures,
  type BillingCycle,
  type PricingPlan,
} from './landingContent';
import { SubscriptionService } from '../../services/subscription.service';
import { InstallAppAction } from '../../components/InstallAppAction';
import { BrandMark } from '../../components/BrandMark';
import { APP_NAME } from '../../config/brand';
import { IconCheck, IconClose, IconMenu } from './LandingIcons';
import { PosMockup } from './PosMockup';
import { ShopArt } from './ShopArt';
import sellScreen from '../../assets/landing-sell.webp';
import phHome from '../../assets/landing-ph-home.webp';
import phSell from '../../assets/landing-ph-sell.webp';
import phStock from '../../assets/landing-ph-stock.webp';
import phOwing from '../../assets/landing-ph-owing.webp';
import phReports from '../../assets/landing-ph-reports.webp';
import sceneCounter from '../../assets/landing-scene-counter.webp';
import sceneShelf from '../../assets/landing-scene-shelf.webp';
import sceneBooks from '../../assets/landing-scene-books.webp';
import './landing.css';

const STORY_SCREENS = { sell: phSell, stock: phStock, reports: phReports } as const;
const SCENES = { counter: sceneCounter, shelf: sceneShelf, books: sceneBooks } as const;
const SHOP_PHOTO_FILES = import.meta.glob<string>('../../assets/landing-type-*.webp', { eager: true, import: 'default' });
const SHOP_PHOTOS: Record<string, string> = Object.fromEntries(Object.entries(SHOP_PHOTO_FILES).map(([path, url]) => [path.replace(/^.*landing-type-|\.webp$/g, ''), url]));

type PricingState =
  | { status: 'loading' }
  | { status: 'ready'; plans: PricingPlan[] }
  | { status: 'unavailable'; cause: 'failed' | 'empty' };

const ArrowIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 8h10M9 4l4 4-4 4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
);

function Cta({ to, children, small }: { to: string; children: ReactNode; small?: boolean }) {
  const cls = `lp-cta ${small ? 'sm' : ''}`;
  const inner = <>{children}<span className="lp-cta-arrow"><ArrowIcon /></span></>;
  return to.startsWith('#') ? <a className={cls} href={to}>{inner}</a> : <Link className={cls} to={to}>{inner}</Link>;
}

function Phone({ src, alt }: { src: string; alt: string }) {
  return <div className="lp-phone"><img src={src} alt={alt} loading="lazy" /></div>;
}

/** A same-page anchor, or a link to another page */
function NavLink({ href, current, ...rest }: { href: string; current?: boolean; className?: string; onClick?: () => void; children: ReactNode }) {
  return href.startsWith('/') ? <Link to={href} {...rest} /> : <a href={href} aria-current={current ? 'location' : undefined} {...rest} />;
}

const d = (n: number) => ({ '--d': n } as CSSProperties);

/** Reveals .lp-reveal as it scrolls in; drives the top progress bar */
function useScrollEffects() {
  const [scrolled, setScrolled] = useState(false);
  const [active, setActive] = useState<string | null>(null);
  useEffect(() => {
    // glide to a section when a menu link is pressed, unless motion is turned down
    const root = document.documentElement;
    const before = root.style.scrollBehavior;
    if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) root.style.scrollBehavior = 'smooth';
    // light up the menu item for the section in the middle of the screen
    let spy: IntersectionObserver | null = null;
    if ('IntersectionObserver' in window) {
      spy = new IntersectionObserver((entries) => {
        for (const e of entries) if (e.isIntersecting) setActive(`#${e.target.id}`);
      }, { rootMargin: '-45% 0px -50% 0px' });
      document.querySelectorAll('.lp-anchor').forEach((el) => spy?.observe(el));
    }
    const top = () => { if (window.scrollY < 200) setActive(null); };
    window.addEventListener('scroll', top, { passive: true });
    return () => { root.style.scrollBehavior = before; spy?.disconnect(); window.removeEventListener('scroll', top); };
  }, []);
  useEffect(() => {
    const items = Array.from(document.querySelectorAll('.lp-reveal'));
    let observer: IntersectionObserver | null = null;
    if ('IntersectionObserver' in window) {
      observer = new IntersectionObserver((entries) => {
        for (const e of entries) if (e.isIntersecting) { e.target.classList.add('in'); observer?.unobserve(e.target); }
      }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
      items.forEach((el) => observer?.observe(el));
    } else items.forEach((el) => el.classList.add('in'));
    const onScroll = () => {
      const max = document.documentElement.scrollHeight - window.innerHeight;
      document.documentElement.style.setProperty('--lp-p', String(max > 0 ? Math.min(1, window.scrollY / max) : 0));
      setScrolled(window.scrollY > 8);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => { observer?.disconnect(); window.removeEventListener('scroll', onScroll); };
  }, []);
  return { scrolled, active };
}

/** Counts up to `to` the first time it scrolls into view */
function CountUp({ to, format = (n) => String(n), ms = 1400 }: { to: number; format?: (n: number) => string; ms?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [value, setValue] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduce || !('IntersectionObserver' in window)) { setValue(to); return; }
    let raf = 0;
    const io = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) return;
      io.disconnect();
      const start = performance.now();
      const tick = (t: number) => {
        const k = Math.min(1, (t - start) / ms);
        setValue(Math.round(to * (1 - Math.pow(1 - k, 3))));
        if (k < 1) raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    }, { threshold: 0.4 });
    io.observe(el);
    return () => { io.disconnect(); cancelAnimationFrame(raf); };
  }, [to, ms]);
  return <span ref={ref} className="tabular-nums">{format(value)}</span>;
}

/** Leans towards the pointer, a little */
function useTilt<T extends HTMLElement>(max = 5) {
  const ref = useRef<T>(null);
  const onMove = (e: React.MouseEvent) => {
    const el = ref.current;
    if (!el || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const r = el.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width - 0.5;
    const y = (e.clientY - r.top) / r.height - 0.5;
    el.style.transform = `perspective(1400px) rotateX(${(-y * max).toFixed(2)}deg) rotateY(${(x * max).toFixed(2)}deg)`;
  };
  const onLeave = () => { if (ref.current) ref.current.style.transform = ''; };
  return { ref, onMouseMove: onMove, onMouseLeave: onLeave };
}

/** The word in the headline: one at a time, sliding up, the box easing to its width */
function TurningWord({ words }: { words: readonly string[] }) {
  const [i, setI] = useState(0);
  const [width, setWidth] = useState<number | null>(null);
  const measure = useRef<(HTMLSpanElement | null)[]>([]);
  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const t = window.setInterval(() => setI((n) => (n + 1) % words.length), 2600);
    return () => window.clearInterval(t);
  }, [words.length]);
  useEffect(() => {
    const fit = () => setWidth(measure.current[i]?.offsetWidth ?? null);
    fit();
    document.fonts?.ready.then(fit).catch(() => {});
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [i]);
  return (
    <span className="lp-turn" style={width ? { width } : undefined}>
      {words.map((w, n) => <span key={w} ref={(el) => { measure.current[n] = el; }} className="lp-turn-measure">{w}</span>)}
      <span key={i} className="lp-turn-word">{words[i]}</span>
      <span key={`u${i}`} className="lp-turn-line" />
    </span>
  );
}

function SectionHead({ label, title, accent, copy, center = true }: { label?: string; title: string; accent?: string; copy?: string; center?: boolean }) {
  return (
    <div className={`lp-reveal ${center ? 'mx-auto max-w-[760px] text-center' : 'max-w-[620px]'}`}>
      {label && <p className="lp-label m-0 mb-4">{label}</p>}
      <h2 className="lp-h2">{title}{accent && <> <span className="lp-brandtext">{accent}</span></>}</h2>
      {copy && <p className={`lp-lead mt-5 ${center ? 'mx-auto max-w-[600px]' : ''}`}>{copy}</p>}
    </div>
  );
}

export default function LandingPage() {
  const { billing: availability } = useBillingAvailability();
  const { scrolled, active } = useScrollEffects();
  const tilt = useTilt<HTMLDivElement>(4);
  const [menuOpen, setMenuOpen] = useState(false);
  const [billing, setBilling] = useState<BillingCycle>('annual');
  const [pricing, setPricing] = useState<PricingState>({ status: 'loading' });
  const [shopIndex, setShopIndex] = useState(0);
  const [shopPaused, setShopPaused] = useState(false);
  const [work, setWork] = useState(0);
  const [workPaused, setWorkPaused] = useState(false);
  const shop = SHOP_TYPES[shopIndex];
  const trialDays = availability?.trialEnabled ? availability.trialDays : 0;

  // The published catalogue is the only source of prices on this page.
  useEffect(() => {
    let active = true;
    SubscriptionService.getPublishedPlans()
      .then((published) => {
        if (!active) return;
        setPricing(published.length === 0 ? { status: 'unavailable', cause: 'empty' } : { status: 'ready', plans: toPricingPlans(published) });
      })
      .catch(() => { if (active) setPricing({ status: 'unavailable', cause: 'failed' }); });
    return () => { active = false; };
  }, []);

  // the "works the way your shop works" tabs move on by themselves
  useEffect(() => {
    if (workPaused) return;
    const t = window.setTimeout(() => setWork((w) => (w + 1) % WORKS.length), 6000);
    return () => window.clearTimeout(t);
  }, [work, workPaused]);

  // one shop in focus at a time
  useEffect(() => {
    if (shopPaused) return;
    const t = window.setTimeout(() => setShopIndex((i) => (i + 1) % SHOP_TYPES.length), 3500);
    return () => window.clearTimeout(t);
  }, [shopIndex, shopPaused]);

  return (
    <div className="lp min-h-dvh">
      <div className="lp-progress" aria-hidden="true" />
      <a className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[70] focus:rounded-md focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-semibold" href="#lp-main">Skip to content</a>

      {/* header */}
      <header className={`lp-header ${scrolled ? 'scrolled' : ''}`}>
        <div className="lp-wrap flex items-center justify-between gap-4">
          <a href="#lp-top" className="group flex items-center gap-2.5 no-underline" aria-label={`${APP_NAME} home`}>
            <span className="transition duration-300 group-hover:-rotate-6 group-hover:scale-110"><BrandMark className="size-9" /></span>
            <span className="text-[19px] font-semibold tracking-[-0.02em]">{APP_NAME}</span>
          </a>
          <nav className="lp-nav hidden lg:flex" aria-label="Primary">
            {NAV_LINKS.map((l) => <NavLink key={l.href} href={l.href} current={active === l.href}>{l.label}</NavLink>)}
          </nav>
          <div className="hidden items-center gap-2 lg:flex">
            <Link to="/login" className="px-3 text-[14px] font-semibold no-underline transition hover:text-[var(--lp-brand)]">Sign in</Link>
            <Cta to="/signup" small>Start free</Cta>
          </div>
          <button type="button" className="grid size-11 place-items-center rounded-full border border-[var(--lp-line)] bg-white transition active:scale-95 lg:hidden" aria-expanded={menuOpen} aria-controls="lp-menu" aria-label={menuOpen ? 'Close menu' : 'Open menu'} onClick={() => setMenuOpen((o) => !o)}>
            {menuOpen ? <IconClose /> : <IconMenu />}
          </button>
        </div>
        {menuOpen && (
          <div id="lp-menu" className="lp-wrap lp-fade mt-3 lg:hidden">
            <div className="lp-card flex flex-col gap-1 p-3">
              {NAV_LINKS.map((l) => <NavLink key={l.href} href={l.href} onClick={() => setMenuOpen(false)} className="rounded-xl px-4 py-3 text-[15px] font-semibold no-underline hover:bg-[var(--lp-brand-soft)]">{l.label}</NavLink>)}
              <div className="mt-2 flex gap-2 border-t border-[var(--lp-line)] pt-3"><Link to="/login" className="lp-ghost flex-1 justify-center">Sign in</Link><Cta to="/signup">Start free</Cta></div>
            </div>
          </div>
        )}
      </header>

      <main id="lp-main">
        <span id="lp-top" />

        {/* hero */}
        <section className="relative overflow-hidden pb-20 pt-10 sm:pt-16">
          <div aria-hidden="true" className="lp-dots absolute inset-x-0 top-0 h-[560px] [mask-image:radial-gradient(70%_80%_at_50%_0%,black,transparent)]" />
          <div className="lp-wrap relative text-center">
            <div className="lp-reveal flex justify-center">
              <span className="lp-pill">
                <span className="flex -space-x-2" aria-hidden="true">{['#4a52e0', '#f5a524', '#0b0f1a', '#8b91ff'].map((c, i) => <span key={c} className="grid size-7 place-items-center rounded-full border-2 border-white text-[11px] font-bold text-white" style={{ background: c }}>{['AO', 'BK', 'CN', 'TE'][i]}</span>)}</span>
                <b className="font-semibold text-[var(--lp-ink)]">{SOCIAL_PROOF}</b> sell with {APP_NAME}
              </span>
            </div>
            <h1 className="lp-h1 lp-reveal mx-auto mt-7 max-w-[1140px]" style={d(1)} aria-label={`Know where every ${HERO_WORDS[0]} in your shop goes.`}>
              <span className="block" aria-hidden="true">Know where every <TurningWord words={HERO_WORDS} /></span>
              <span className="block" aria-hidden="true">in your shop goes.</span>
            </h1>
            <p className="lp-lead lp-reveal mx-auto mt-6 max-w-[660px]" style={d(2)}>You run the shop. {APP_NAME} keeps the count: what you sold, what's left on the shelf, who still owes you, and the cash that should be in your till. On the phone you already have.</p>
            <div className="lp-reveal mt-9 flex flex-wrap items-center justify-center gap-3" style={d(3)}>
              <Cta to="/signup">Start free</Cta>
              <Link className="lp-ghost" to="/demo">Try a sale first</Link>
            </div>

            <div className="relative mt-16 sm:mt-20">
              <div className="lp-reveal" style={d(4)}>
                <div {...tilt} className="transition-transform duration-300 ease-out [transform-style:preserve-3d]"><PosMockup /></div>
              </div>
              <div className="lp-float absolute left-[1%] top-[10%] hidden w-[250px] lg:block">
                <div className="lp-card p-4 text-left">
                  <p className="lp-label m-0 flex items-center gap-2"><span className="size-2 animate-pulse rounded-full bg-[#22c55e]" />Money in today</p>
                  <p className="m-0 mt-1 text-[28px] font-semibold tracking-tight"><CountUp to={89500} format={formatNaira} /></p>
                  <p className="m-0 text-[12.5px] text-[#15803d]">▲ ₦16,100 more than yesterday</p>
                </div>
              </div>
              <div className="lp-float d2 lp-reveal absolute right-[0%] top-[44%] hidden w-[250px] lg:block">
                <div className="lp-card p-4 text-left">
                  <p className="m-0 text-[14px] font-semibold">Your busiest hours</p>
                  <p className="m-0 text-[12px] text-[var(--lp-ink-3)]">Every sale counts.</p>
                  <div className="mt-3 flex h-16 items-end gap-1.5" aria-hidden="true">{[30, 52, 40, 70, 58, 92, 64].map((h, i) => <span key={i} className="lp-grow flex-1 rounded-t-md" style={{ height: `${h}%`, background: i === 5 ? 'var(--lp-amber)' : 'var(--lp-brand-tint)', ...d(i) }} />)}</div>
                </div>
              </div>
              <div className="lp-float d3 absolute left-[7%] top-[64%] hidden lg:block">
                <span className="lp-pill !py-2 !pl-3"><span className="size-2 rounded-full bg-[var(--lp-amber)]" />Peak Milk Tin · only 3 left</span>
              </div>
            </div>
          </div>
        </section>

        {/* marquee */}
        <div className="lp-marquee py-4" aria-label={`What ${APP_NAME} does`}>
          <div className="lp-marquee-track">
            {[0, 1].map((copy) => (
              <ul key={copy} className="m-0 flex list-none items-center p-0" aria-hidden={copy === 1}>
                {MARQUEE.map((m) => <li key={m} className="flex items-center whitespace-nowrap px-6 text-[15px] font-medium"><span className="mr-6 text-[var(--lp-amber)]">✦</span>{m}</li>)}
              </ul>
            ))}
          </div>
        </div>

        {/* the counter, the shelf and the books */}
        <section className="lp-section lp-anchor" id="features">
          <div className="lp-wrap">
            <SectionHead label="One sale, three updates" title="The counter, the shelf and the books." accent="All talking to each other." copy="When you sell something, the shelf count goes down and the money goes in your books. You don't write anything twice." />
            <div className="mt-14 grid gap-6 lg:grid-cols-3">
              {CONNECTED.map((c, i) => (
                <article key={c.id} className="lp-card lp-lift lp-reveal flex flex-col p-3" style={d(i)}>
                  <div className="lp-scene grid h-[260px] place-items-center p-6">
                    <img src={SCENES[c.id as keyof typeof SCENES]} alt="" loading="lazy" className="!h-full !w-full" />
                    <div className="relative z-10 w-full max-w-[250px] rounded-2xl bg-white/95 p-3.5 text-[12.5px] shadow-[0_20px_40px_-16px_rgba(0,0,0,.6)] backdrop-blur">
                      {c.id === 'counter' && <>
                        <p className="m-0 flex justify-between font-semibold">Sale #001043 <span className="rounded-full bg-[#dcfce7] px-2 text-[10.5px] text-[#15803d]">Paid</span></p>
                        {[['Indomie (carton)', '₦11,500'], ['Coca-Cola × 3', '₦1,200']].map(([n, v]) => <p key={n} className="m-0 mt-1.5 flex justify-between text-[var(--lp-ink-2)]"><span>{n}</span><b className="text-[var(--lp-ink)]">{v}</b></p>)}
                        <p className="m-0 mt-3 flex justify-between rounded-lg bg-[var(--lp-brand)] px-2.5 py-2 font-semibold text-white"><span>Transfer</span><span>₦12,700</span></p>
                      </>}
                      {c.id === 'shelf' && <>
                        {[['Coca-Cola 50cl', 46, 43], ['Indomie (carton)', 22, 21]].map(([n, a, b]) => <div key={n as string} className="mb-2.5"><p className="m-0 flex justify-between"><span>{n}</span><span className="text-[var(--lp-ink-3)]">{a} → <b className="text-[var(--lp-ink)]">{b}</b></span></p><span className="mt-1 block h-1.5 rounded-full bg-[var(--lp-brand-tint)]"><span className="lp-fill block h-1.5 rounded-full bg-[var(--lp-brand)]" style={{ width: `${Math.round(((b as number) / 50) * 100)}%` }} /></span></div>)}
                        <p className="m-0 mt-2 flex items-center justify-between rounded-lg bg-[var(--lp-amber-soft)] px-2.5 py-2 font-semibold text-[#9a5b00]"><span>Peak Milk · 3 left</span><span className="rounded-full bg-white px-2 text-[10.5px]">Restock</span></p>
                      </>}
                      {c.id === 'books' && <>
                        <p className="lp-label m-0 !text-[10px]">Customers owe you</p>
                        <p className="m-0 text-[22px] font-semibold tracking-tight"><CountUp to={24300} format={formatNaira} /></p>
                        <p className="m-0 mt-2 rounded-xl rounded-bl-sm bg-[#dcf8c6] px-2.5 py-2 text-[11.5px] text-[#1f3d1c]">Hello Mama Nkechi, a reminder that ₦18,500 is still open at Ada Supermarket. Thank you!</p>
                      </>}
                    </div>
                  </div>
                  <div className="flex flex-1 flex-col px-3 pb-3 pt-5">
                    <p className="lp-label m-0">{c.eyebrow}</p>
                    <h3 className="lp-h3 mt-2 !text-[26px]">{c.title}</h3>
                    <p className="m-0 mt-2 text-[15px] leading-relaxed text-[var(--lp-ink-2)]">{c.copy}</p>
                    <NavLink href={c.href} className="group mt-4 inline-flex items-center gap-1.5 text-[14px] font-semibold text-[var(--lp-brand)] no-underline">{c.cta}<span className="transition group-hover:translate-x-1"><ArrowIcon /></span></NavLink>
                  </div>
                </article>
              ))}
            </div>
          </div>
        </section>

        {/* your day */}
        <section className="lp-section lp-anchor" id="story">
          <div className="lp-wrap">
            <SectionHead label="Opening to closing" title="Your day, from the first customer" accent="to the last naira." />
            <div className="mt-14 space-y-8">
              {STORY.map((step, i) => (
                <article key={step.title} className="lp-stack-item" style={{ top: `${92 + i * 16}px` }}>
                  <div className={`lp-card grid items-center gap-10 overflow-hidden p-7 sm:p-12 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] ${i === 1 ? '!bg-[var(--lp-brand-soft)]' : i === 2 ? '!bg-[#fffaf0]' : ''}`}>
                    <div className="lp-reveal">
                      <h3 className="lp-h2 !text-[clamp(34px,4vw,54px)]">{step.title}</h3>
                      <p className="lp-lead mt-5">{step.copy}</p>
                      <ul className="m-0 mt-7 list-none space-y-3 p-0">
                        {step.bullets.map((b, j) => <li key={b} className="lp-reveal flex gap-3 text-[15.5px] text-[var(--lp-ink-2)]" style={d(j + 1)}><span className="grid size-6 shrink-0 place-items-center rounded-full bg-[var(--lp-brand)] text-white"><IconCheck width={13} /></span>{b}</li>)}
                      </ul>
                      <div className="mt-8"><Cta to={step.cta.href} small>{step.cta.label}</Cta></div>
                    </div>
                    <div className="relative mx-auto w-full max-w-[290px]">
                      <div aria-hidden="true" className="absolute inset-[-16%] rounded-full border-[22px] border-[var(--lp-brand)]/[.06]" />
                      <div aria-hidden="true" className="lp-sway absolute -right-6 top-12 size-14 rounded-[18px] bg-[var(--lp-amber)] shadow-[0_20px_40px_-18px_rgba(245,165,36,.9)]" style={{ '--r': '12deg' } as CSSProperties} />
                      <div className="relative transition duration-500 hover:-translate-y-2 hover:rotate-[-1.5deg]"><Phone src={STORY_SCREENS[step.screen]} alt={`${APP_NAME} on a phone: ${step.title}`} /></div>
                      <div className="lp-float absolute -left-12 bottom-16 max-w-[230px]"><span className="lp-pill !items-start !rounded-2xl !py-2.5 !pl-3 text-left !text-[13px] !font-semibold !text-[var(--lp-ink)] shadow-lg"><span className="mt-1 size-2 shrink-0 rounded-full bg-[#22c55e]" />{step.toast}</span></div>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </div>
        </section>

        {/* one interactive block for offline, the counter, receipts and screens */}
        <section className="lp-section lp-anchor bg-[var(--lp-night)] text-white" id="works" onMouseEnter={() => setWorkPaused(true)} onMouseLeave={() => setWorkPaused(false)}>
          <div className="lp-wrap">
            <div className="lp-reveal mx-auto max-w-[760px] text-center">
              <p className="lp-label m-0 mb-4 !text-white/50">Built for real shops</p>
              <h2 className="lp-h2 !text-white">It works the way <span className="lp-brandtext !text-[#a3a8ff]">your shop works.</span></h2>
            </div>
            <div className="lp-reveal mx-auto mt-10 flex max-w-[760px] flex-wrap justify-center gap-2" role="tablist" aria-label="How it fits your shop">
              {WORKS.map((w, i) => (
                <button key={w.id} type="button" role="tab" aria-selected={work === i} onClick={() => setWork(i)}
                  className={`relative overflow-hidden rounded-full px-5 py-2.5 text-[14px] font-semibold transition ${work === i ? 'bg-white text-[var(--lp-ink)]' : 'bg-white/[.07] text-white/70 hover:bg-white/[.14] hover:text-white'}`}>
                  {w.label}
                  {work === i && !workPaused && <span key={`bar-${work}`} aria-hidden="true" className="lp-tabbar absolute inset-x-3 bottom-1 h-[2px] rounded-full bg-[var(--lp-brand)]" />}
                </button>
              ))}
            </div>
            <div key={WORKS[work].id} className="lp-fade mt-12 grid items-center gap-10 lg:grid-cols-[minmax(0,.9fr)_minmax(0,1.1fr)]" role="tabpanel">
              <div>
                <h3 className="lp-h2 !text-[clamp(34px,4vw,52px)] !text-white">{WORKS[work].title}</h3>
                <p className="lp-lead mt-5 !text-white/70">{WORKS[work].copy}</p>
                {WORKS[work].id === 'counter' && <div className="mt-6 flex flex-wrap gap-2">{['Phone camera', 'Barcode scanner', 'Receipt printer', 'Moniepoint terminal'].map((x, i) => <span key={x} className="lp-pop rounded-full border border-white/15 bg-white/[.06] px-3.5 py-2 text-[13px] font-semibold" style={{ animationDelay: `${i * 80}ms` }}>{x}</span>)}</div>}
              </div>
              <div className="relative">
                {WORKS[work].id === 'offline' && (
                  <div className="relative mx-auto max-w-[280px]"><Phone src={phHome} alt={`The ${APP_NAME} home screen`} />
                    <span className="lp-pop absolute -right-10 top-20 rounded-full bg-[var(--lp-amber)] px-4 py-2 text-[13px] font-bold text-[var(--lp-ink)] shadow-lg">● Offline · 2 sales waiting</span>
                    <span className="lp-pop absolute -left-14 bottom-24 rounded-full bg-white px-4 py-2 text-[13px] font-bold text-[var(--lp-ink)] shadow-lg" style={{ animationDelay: '400ms' }}>✓ Back online · sent</span></div>
                )}
                {WORKS[work].id === 'counter' && <PosMockup className="scale-95" />}
                {WORKS[work].id === 'receipts' && (
                  <div className="mx-auto grid max-w-[560px] items-start gap-5 sm:grid-cols-2">
                    <div className="lp-pop rounded-[10px] bg-white p-5 font-mono text-[12px] text-[var(--lp-ink)]">
                      <p className="m-0 text-center font-sans text-[14px] font-bold">Ada Supermarket</p>
                      <p className="m-0 text-center text-[var(--lp-ink-3)]">Receipt #001043</p>
                      <div className="my-3 border-t border-dashed border-[var(--lp-line)]" />
                      {[['Indomie (carton)', '11,500'], ['Coca-Cola x3', '1,200'], ['Peak Milk Tin', '3,200']].map(([n, v]) => <p key={n} className="m-0 flex justify-between py-0.5"><span>{n}</span><span>₦{v}</span></p>)}
                      <div className="my-3 border-t border-dashed border-[var(--lp-line)]" />
                      <p className="m-0 flex justify-between font-bold"><span>TOTAL</span><span>₦15,900</span></p>
                    </div>
                    <div className="lp-pop rounded-[24px] bg-[#e7ddd3] p-4" style={{ animationDelay: '200ms' }}>
                      <div className="rounded-2xl rounded-br-sm bg-[#dcf8c6] p-3 text-[12.5px] leading-relaxed text-[#1f3d1c]"><b>Ada Supermarket</b><br />Receipt #001043<br /><b>Total ₦15,900</b> · paid by transfer<br />Thank you!<span className="mt-1 block text-right text-[10px] text-[#5b7a57]">15:06 ✓✓</span></div>
                    </div>
                  </div>
                )}
                {WORKS[work].id === 'screens' && (
                  <div className="relative mx-auto max-w-[620px] pb-10">
                    <div className="lp-pop rounded-[18px] bg-[#1a1f2e] p-2.5"><img src={sellScreen} alt={`The ${APP_NAME} sell screen on a computer`} className="block w-full rounded-[10px]" loading="lazy" /></div>
                    <div className="lp-pop absolute -bottom-2 right-2 w-[24%] min-w-[100px]" style={{ animationDelay: '250ms' }}><Phone src={phOwing} alt="Who owes you, on a phone" /></div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* whatever you sell: one shop in focus at a time */}
        <section className="lp-section lp-anchor" id="shops" onMouseEnter={() => setShopPaused(true)} onMouseLeave={() => setShopPaused(false)}>
          <div className="lp-wrap">
            <SectionHead label="Made for your kind of shop" title="Whatever you sell," accent="it fits your counter." copy={`Tell us what kind of shop you run when you sign up, and ${APP_NAME} shows the fields and words that fit.`} />
            <div className="lp-reveal mt-12 grid items-stretch gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]" style={d(1)}>
              <div className="relative min-h-[380px] overflow-hidden rounded-[28px] bg-[var(--lp-night)] text-white" aria-live="polite">
                {SHOP_TYPES.map((t, n) => (
                  <img key={t.id} src={SHOP_PHOTOS[t.id]} alt={n === shopIndex ? `${t.label}: ${t.line}` : ''} loading="lazy"
                    className={`lp-shop-photo absolute inset-0 !h-full !w-full object-cover ${n === shopIndex ? 'on' : ''}`} />
                ))}
                <div aria-hidden="true" className="absolute inset-0 bg-[linear-gradient(180deg,rgb(8_12_20/0)_35%,rgb(8_12_20/.82))]" />
                <div key={shop.id} className="absolute inset-x-0 bottom-0 flex items-end gap-4 p-6 pb-9 sm:p-8 sm:pb-10">
                  <span className="lp-pop grid size-14 shrink-0 place-items-center rounded-2xl bg-white/95 backdrop-blur"><ShopArt id={shop.id} className="size-10" /></span>
                  <div className="min-w-0">
                    <h3 className="lp-h3 lp-fade !text-white">{shop.label}</h3>
                    <p className="lp-fade m-0 mt-1 text-[15.5px] text-white/80" style={{ animationDelay: '120ms' }}>{shop.line}</p>
                  </div>
                </div>
                <span aria-hidden="true" className="absolute inset-x-6 bottom-4 h-[3px] overflow-hidden rounded-full bg-white/20 sm:inset-x-8">
                  {!shopPaused && <span key={`bar-${shopIndex}`} className="lp-tabbar block h-full rounded-full bg-[var(--lp-amber)]" style={{ animationDuration: '3.5s' }} />}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5 lg:grid-cols-2" role="tablist" aria-label="Kinds of shop">
                {SHOP_TYPES.map((t, i) => {
                  const on = i === shopIndex;
                  return (
                    <button key={t.id} type="button" role="tab" aria-selected={on} onClick={() => setShopIndex(i)} onFocus={() => setShopIndex(i)}
                      className={`group flex items-center gap-3 rounded-2xl border px-3 py-2.5 text-left transition duration-300 sm:flex-col sm:text-center lg:flex-row lg:text-left ${on ? 'border-[var(--lp-brand)] bg-white' : 'border-transparent bg-[#fafafc] opacity-55 hover:opacity-100'}`}>
                      <span className={`grid size-11 shrink-0 place-items-center rounded-xl transition duration-300 ${on ? 'bg-[var(--lp-brand-soft)]' : 'bg-white grayscale group-hover:grayscale-0'}`}><ShopArt id={t.id} className="size-8" /></span>
                      <span className={`text-[14px] font-semibold ${on ? 'text-[var(--lp-brand)]' : ''}`}>{t.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </section>

        {/* pricing */}
        <section className="lp-section lp-anchor" id="pricing">
          <div className="lp-wrap">
            <SectionHead label="Pricing" title="Simple plans." accent="Room to grow." copy={trialDays > 0 ? `Try any plan free for ${trialDays} days. No card needed to start.` : 'No card needed to start.'} />
            <div className="mt-8 flex flex-col items-center gap-2">
              <div className="relative inline-grid grid-cols-2 rounded-full bg-[var(--lp-brand-soft)] p-1" role="group" aria-label="Billing period">
                <span aria-hidden="true" className="absolute inset-y-1 left-1 w-[calc(50%-4px)] rounded-full bg-white shadow transition-transform duration-300" style={{ transform: billing === 'annual' ? 'translateX(100%)' : 'none' }} />
                {(['monthly', 'annual'] as const).map((cycle) => (
                  <button key={cycle} type="button" aria-pressed={billing === cycle} onClick={() => setBilling(cycle)}
                    className={`relative inline-flex h-10 items-center justify-center gap-2 rounded-full px-5 text-[14px] font-semibold transition ${billing === cycle ? '' : 'text-[var(--lp-ink-3)]'}`}>
                    {cycle === 'monthly' ? 'Monthly' : 'Yearly'}
                    {cycle === 'annual' && <span className="rounded-full bg-[var(--lp-amber)] px-2 py-0.5 text-[11px] font-bold text-[var(--lp-ink)]">{ANNUAL_SAVINGS_LABEL}</span>}
                  </button>
                ))}
              </div>
              <p className="m-0 text-[13px] text-[var(--lp-ink-3)]" aria-live="polite">{billingNote(billing)}</p>
            </div>

            {pricing.status === 'loading' && <p className="m-0 mt-10 text-center text-[14px] text-[var(--lp-ink-3)]" role="status">Loading plans…</p>}
            {pricing.status === 'ready' && (
              <div className={`mx-auto mt-10 grid gap-5 sm:grid-cols-2 ${pricing.plans.length <= 3 ? 'lg:max-w-[1040px] lg:grid-cols-3' : 'lg:grid-cols-4'}`}>
                {pricing.plans.map((plan, i) => {
                  const price = priceFor(plan, billing);
                  const saving = monthsFree(plan.monthlyPrice, plan.annualPrice);
                  const struck = billing === 'annual' && plan.monthlyPrice != null && saving > 0 ? formatNaira(plan.monthlyPrice * 12) : null;
                  return (
                    <article key={plan.id} className={`lp-card lp-lift lp-reveal relative flex flex-col p-7 ${plan.featured ? '!border-[var(--lp-brand)] !bg-[var(--lp-ink)] text-white' : ''}`} style={d(i)}>
                      {plan.featured && <span className="absolute -top-3 left-7 rounded-full bg-[var(--lp-amber)] px-3 py-1 text-[12px] font-bold text-[var(--lp-ink)]">Most popular</span>}
                      <h3 className="m-0 font-serif text-[26px] font-normal tracking-[-0.02em]">{plan.name}</h3>
                      {plan.description && <p className={`m-0 mt-1 text-[14px] ${plan.featured ? 'text-white/65' : 'text-[var(--lp-ink-2)]'}`}>{plan.description}</p>}
                      <p className="m-0 mt-5 flex flex-wrap items-baseline gap-2">
                        {struck && <s className={`text-[15px] ${plan.featured ? 'text-white/45' : 'text-[var(--lp-ink-3)]'}`}>{struck}</s>}
                        <span key={`${plan.id}-${billing}`} className="lp-pop text-[34px] font-semibold tracking-[-0.03em] tabular-nums">{price.amount}</span>
                        {price.suffix && <span className={`text-[14px] ${plan.featured ? 'text-white/55' : 'text-[var(--lp-ink-3)]'}`}>{price.suffix}</span>}
                      </p>
                      <p className={`m-0 mt-1 text-[13px] ${plan.featured ? 'text-white/55' : 'text-[var(--lp-ink-3)]'}`}>{plan.userLimit}{billing === 'annual' && saving > 0 && <span className="font-semibold text-[var(--lp-amber)]"> · save {saving} months</span>}</p>
                      <ul className={`m-0 mt-6 flex-1 list-none space-y-2.5 border-t p-0 pt-6 ${plan.featured ? 'border-white/10' : 'border-[var(--lp-line)]'}`}>
                        {visiblePricingFeatures(plan.features).map((f) => <li key={f.key ?? f.label} className={`flex gap-2.5 text-[14px] ${plan.featured ? 'text-white/80' : 'text-[var(--lp-ink-2)]'}`}><span className={`mt-0.5 shrink-0 ${plan.featured ? 'text-[var(--lp-amber)]' : 'text-[var(--lp-brand)]'}`}><IconCheck width={16} /></span>{f.label}</li>)}
                      </ul>
                      {plan.onboardingNote && <p className={`m-0 mt-4 rounded-xl px-3 py-2 text-[12.5px] ${plan.featured ? 'bg-white/10 text-white/75' : 'bg-[var(--lp-brand-soft)] text-[var(--lp-ink-2)]'}`}>{plan.onboardingNote}</p>}
                      <div className="mt-6">
                        {plan.ctaHref.startsWith('mailto:') ? <a className="lp-ghost w-full justify-center" href={plan.ctaHref}>{plan.ctaLabel}</a>
                          : plan.featured ? <Link className="lp-cta sm !bg-white !text-[var(--lp-ink)]" to={plan.ctaHref}>{trialDays > 0 && availability?.paymentSystem !== 'LIVE' ? 'Start free trial' : plan.ctaLabel}<span className="lp-cta-arrow !bg-[var(--lp-brand)] !text-white"><ArrowIcon /></span></Link>
                          : <Cta to={plan.ctaHref} small>{trialDays > 0 && availability?.paymentSystem !== 'LIVE' ? 'Start free trial' : plan.ctaLabel}</Cta>}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
            {pricing.status === 'unavailable' && (
              <p className="lp-card m-0 mx-auto mt-10 max-w-[640px] p-6 text-center text-[14px] leading-6 text-[var(--lp-ink-2)]" role="status">
                {pricing.cause === 'failed'
                  ? <>We couldn't load our plans, so no price is shown here rather than one that may be out of date. Email <a className="font-semibold text-[var(--lp-brand)]" href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> and we'll confirm current pricing.</>
                  : <>No plans are published right now. Please check back shortly.</>}
              </p>
            )}
          </div>
        </section>

        {/* FAQ, compact */}
        <section className="lp-anchor lp-anchor-tight pb-20 pt-4" id="faq">
          <div className="lp-wrap">
            <div className="lp-reveal mx-auto max-w-[900px]">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <h2 className="lp-h3">Questions shopkeepers ask</h2>
                <a className="text-[14px] font-semibold text-[var(--lp-brand)] no-underline" href={`mailto:${CONTACT_EMAIL}`}>Ask us something else →</a>
              </div>
              <div className="mt-6 grid gap-x-8 sm:grid-cols-2">
                {FAQ.map((f) => (
                  <details key={f.q} className="group border-b border-[var(--lp-line)] py-4 [&_summary::-webkit-details-marker]:hidden">
                    <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-[15px] font-semibold transition hover:text-[var(--lp-brand)]">{f.q}<span className="grid size-6 shrink-0 place-items-center rounded-full bg-[var(--lp-brand-soft)] text-[15px] text-[var(--lp-brand)] transition duration-300 group-open:rotate-45 group-open:bg-[var(--lp-brand)] group-open:text-white">+</span></summary>
                    <p className="lp-fade m-0 mt-2 text-[14px] leading-relaxed text-[var(--lp-ink-2)]">{f.a}</p>
                  </details>
                ))}
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* footer: under the shop's awning */}
      <footer className="relative bg-[var(--lp-night)] text-white">
        <div aria-hidden="true" className="lp-awning absolute inset-x-0 -top-[1px] rotate-180" />
        <div className="lp-wrap grid gap-12 pb-10 pt-24 lg:grid-cols-[1.2fr_1fr]">
          <div>
            <h2 className="lp-h2 !text-white">Your shop, <span className="lp-brandtext !text-[#a3a8ff]">counted.</span></h2>
            <p className="m-0 mt-4 max-w-[420px] text-[16px] leading-relaxed text-white/60">Set up in minutes on the phone you already have. Free to start, no card needed.</p>
            <div className="mt-7 flex flex-wrap gap-3">
              <Link to="/signup" className="lp-cta !bg-white !text-[var(--lp-ink)]">Start free<span className="lp-cta-arrow !bg-[var(--lp-brand)] !text-white"><ArrowIcon /></span></Link>
              <InstallAppAction className="lp-ghost !border-white/20 !bg-transparent !text-white" label="Install on your phone" />
            </div>
          </div>
          <div className="grid grid-cols-3 gap-6 text-[14px]">
            <nav aria-label="Product" className="flex flex-col gap-2.5"><p className="lp-label m-0 mb-1 !text-white/40">Product</p>{NAV_LINKS.map((l) => <NavLink key={l.href} href={l.href} className="text-white/70 no-underline transition hover:translate-x-1 hover:text-white">{l.label}</NavLink>)}</nav>
            <nav aria-label="Account" className="flex flex-col gap-2.5"><p className="lp-label m-0 mb-1 !text-white/40">Account</p>
              <Link to="/signup" className="text-white/70 no-underline transition hover:translate-x-1 hover:text-white">Start free</Link><Link to="/login" className="text-white/70 no-underline transition hover:translate-x-1 hover:text-white">Sign in</Link><Link to="/forgot-password" className="text-white/70 no-underline transition hover:translate-x-1 hover:text-white">Reset password</Link></nav>
            <nav aria-label="Company" className="flex flex-col gap-2.5"><p className="lp-label m-0 mb-1 !text-white/40">Company</p>
              <Link to="/privacy" className="text-white/70 no-underline transition hover:translate-x-1 hover:text-white">Privacy</Link><Link to="/terms" className="text-white/70 no-underline transition hover:translate-x-1 hover:text-white">Terms</Link>
              <a href={`mailto:${CONTACT_EMAIL}`} className="text-white/70 no-underline transition hover:translate-x-1 hover:text-white">Contact</a></nav>
          </div>
        </div>
        <div aria-hidden="true" className="lp-wrap flex select-none items-center justify-center gap-[2vw] overflow-hidden pb-4">
          <BrandMark className="size-[clamp(48px,9vw,128px)] opacity-90" />
          <span className="lp-shimmer font-serif text-[clamp(64px,15vw,210px)] leading-[1] tracking-[-0.04em]">{APP_NAME}</span>
        </div>
        <div className="lp-wrap flex flex-col gap-1 border-t border-white/10 py-6 text-[13px] text-white/45 sm:flex-row sm:justify-between">
          <p className="m-0">© {new Date().getFullYear()} {APP_NAME} by {COMPANY_NAME}.</p>
          <p className="m-0">Made with care for the people behind the counter.</p>
        </div>
      </footer>
    </div>
  );
}
