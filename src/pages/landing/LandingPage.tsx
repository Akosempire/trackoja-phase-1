// The public landing page. Copy lives in landingContent.ts; prices come only
// from the published catalogue (SubscriptionService.getPublishedPlans()).
import { useBillingAvailability } from '../../hooks/useBillingAvailability';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from '../../routes/nav';
import {
  ANNUAL_SAVINGS_LABEL,
  COMPANY_NAME,
  CONNECTED,
  CONTACT_EMAIL,
  FACTS,
  FAQ,
  MARQUEE,
  NAV_LINKS,
  SHOP_TYPES,
  STORY,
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
import { LiveDemo } from './LiveDemo';
import sellScreen from '../../assets/landing-sell.webp';
import phHome from '../../assets/landing-ph-home.webp';
import phSell from '../../assets/landing-ph-sell.webp';
import phStock from '../../assets/landing-ph-stock.webp';
import phOwing from '../../assets/landing-ph-owing.webp';
import phReports from '../../assets/landing-ph-reports.webp';
import './landing.css';

const SHOP_PICTURES = import.meta.glob<string>('../../assets/landing-shop-*.webp', { eager: true, import: 'default' });
const shopPicture = (id: string) => SHOP_PICTURES[`../../assets/landing-shop-${id}.webp`];
const STORY_SCREENS = { sell: phSell, stock: phStock, reports: phReports } as const;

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

function Pill({ children, dot }: { children: ReactNode; dot?: boolean }) {
  return <span className="lp-pill">{dot && <span className="lp-pill-dot" />}{children}</span>;
}

function Phone({ src, alt, className = '' }: { src: string; alt: string; className?: string }) {
  return <div className={`lp-phone ${className}`}><img src={src} alt={alt} loading="lazy" /></div>;
}

/** Adds .in to every .lp-reveal as it scrolls into view; drives the top progress bar */
function useScrollEffects() {
  const [scrolled, setScrolled] = useState(false);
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
  return scrolled;
}

function RotatingBadge() {
  const text = 'KEEPS SELLING OFFLINE • NAIRA FIRST • PHONE AND COMPUTER • ';
  return (
    <div className="lp-badge" aria-hidden="true">
      <svg viewBox="0 0 120 120">
        <defs><path id="lp-circle" d="M60,60 m-44,0 a44,44 0 1,1 88,0 a44,44 0 1,1 -88,0" /></defs>
        <text fontSize="9.4" fontWeight="700" letterSpacing="1.6" fill="#fff"><textPath href="#lp-circle">{text}</textPath></text>
        <g transform="translate(47 47) scale(.4)"><rect width="64" height="64" rx="16" fill="#fff" /><rect x="15" y="40" width="9" height="13" rx="2" fill="#f2785c" /><rect x="27.5" y="33" width="9" height="20" rx="2" fill="#f2785c" /><rect x="40" y="26" width="9" height="27" rx="2" fill="#4a52e0" /><rect x="11" y="12" width="42" height="7" rx="3" fill="#4a52e0" /></g>
      </svg>
    </div>
  );
}

export default function LandingPage() {
  const { billing: availability } = useBillingAvailability();
  const scrolled = useScrollEffects();
  const [menuOpen, setMenuOpen] = useState(false);
  const [billing, setBilling] = useState<BillingCycle>('annual');
  const [pricing, setPricing] = useState<PricingState>({ status: 'loading' });
  const [shopId, setShopId] = useState(SHOP_TYPES[0].id);
  const [receiptTab, setReceiptTab] = useState<'printed' | 'whatsapp'>('printed');
  const shop = useMemo(() => SHOP_TYPES.find((s) => s.id === shopId) ?? SHOP_TYPES[0], [shopId]);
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

  return (
    <div className="lp min-h-dvh">
      <div className="lp-progress" aria-hidden="true" />
      <a className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[70] focus:rounded-md focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-semibold" href="#lp-main">Skip to content</a>

      {/* 1. header */}
      <header className={`lp-header ${scrolled ? 'scrolled' : ''}`}>
        <div className="lp-wrap flex items-center justify-between gap-4">
          <a href="#lp-top" className="flex items-center gap-2.5 no-underline" aria-label={`${APP_NAME} home`}>
            <BrandMark className="size-9" />
            <span className="text-[19px] font-extrabold tracking-[-0.03em]">{APP_NAME}</span>
          </a>
          <nav className="lp-nav hidden lg:flex" aria-label="Primary">
            {NAV_LINKS.map((l) => <a key={l.href} href={l.href}>{l.label}</a>)}
          </nav>
          <div className="hidden items-center gap-2 lg:flex">
            <Link to="/login" className="px-3 text-[14px] font-semibold no-underline hover:text-[var(--lp-indigo)]">Sign in</Link>
            <Cta to="/signup" small>Start free</Cta>
          </div>
          <button type="button" className="grid size-11 place-items-center rounded-full border border-[var(--lp-line)] bg-white lg:hidden" aria-expanded={menuOpen} aria-controls="lp-menu" aria-label={menuOpen ? 'Close menu' : 'Open menu'} onClick={() => setMenuOpen((o) => !o)}>
            {menuOpen ? <IconClose /> : <IconMenu />}
          </button>
        </div>
        {menuOpen && (
          <div id="lp-menu" className="lp-wrap mt-3 lg:hidden">
            <div className="lp-card flex flex-col gap-1 p-3">
              {NAV_LINKS.map((l) => <a key={l.href} href={l.href} onClick={() => setMenuOpen(false)} className="rounded-xl px-4 py-3 text-[15px] font-semibold no-underline hover:bg-[var(--lp-lav)]">{l.label}</a>)}
              <div className="mt-2 flex gap-2 border-t border-[var(--lp-line)] pt-3"><Link to="/login" className="lp-ghost flex-1 justify-center">Sign in</Link><Cta to="/signup">Start free</Cta></div>
            </div>
          </div>
        )}
      </header>

      <main id="lp-main">
        <span id="lp-top" />
        {/* 2. hero */}
        <section className="relative overflow-hidden pb-24 pt-10 sm:pt-16">
          <div aria-hidden="true" className="lp-glow absolute inset-0" />
          <div aria-hidden="true" className="lp-dots absolute inset-x-0 top-0 h-[520px] [mask-image:linear-gradient(to_bottom,black,transparent)]" />
          <div className="lp-wrap relative text-center">
            <div className="lp-reveal flex flex-wrap items-center justify-center gap-2">
              <span className="lp-pill"><span className="flex -space-x-1.5" aria-hidden="true">{['🛒', '💊', '👗', '🍲'].map((e) => <span key={e} className="grid size-6 place-items-center rounded-full border-2 border-white bg-[var(--lp-lav)] text-[12px]">{e}</span>)}</span>Made for shops across Nigeria</span>
              <Link to="/signup" className="inline-flex items-center gap-1 rounded-full bg-[var(--lp-indigo-soft)] px-3 py-1.5 text-[13px] font-semibold text-[var(--lp-indigo)] no-underline">Start free <ArrowIcon /></Link>
            </div>
            <h1 className="lp-h1 lp-reveal mx-auto mt-6 max-w-[980px]">Everything your shop needs <span className="lp-grad">to sell, in one simple app.</span></h1>
            <p className="lp-lead lp-reveal mx-auto mt-6 max-w-[640px]">Sales, stock, customer credit and your till. On your phone and computer, and it keeps selling when the internet drops.</p>
            <div className="lp-reveal mt-8 flex flex-wrap items-center justify-center gap-3">
              <Cta to="/signup">Start free</Cta>
              <InstallAppAction className="lp-ghost" label="Install on your phone" />
            </div>
            <p className="lp-reveal m-0 mt-4 text-[13px] text-[var(--lp-ink-3)]">{trialDays > 0 ? `${trialDays}-day free trial · ` : ''}No card needed to start</p>

            <div className="relative mt-14 sm:mt-20">
              <div className="lp-reveal"><PosMockup /></div>
              <div className="absolute -top-6 right-[2%] hidden sm:block lg:-top-10 lg:right-[4%]"><RotatingBadge /></div>
              <div className="lp-float absolute left-[1%] top-[12%] hidden w-[240px] lg:block">
                <div className="lp-card p-4 text-left">
                  <p className="m-0 flex items-center gap-2 text-[12px] font-semibold text-[var(--lp-ink-3)]"><span className="size-2 rounded-full bg-[#22c55e]" />Payment received · Transfer</p>
                  <p className="m-0 mt-1 flex items-baseline justify-between"><span className="text-[22px] font-extrabold tracking-tight">₦22,200</span><span className="rounded-full bg-[#dcfce7] px-2 py-0.5 text-[11px] font-bold text-[#15803d]">Paid</span></p>
                </div>
              </div>
              <div className="lp-float d2 absolute right-[0%] top-[46%] hidden w-[250px] lg:block">
                <div className="lp-card p-4 text-left">
                  <p className="m-0 text-[13px] font-bold">A clearer picture of your day</p>
                  <p className="m-0 text-[12px] text-[var(--lp-ink-3)]">Every sale counts.</p>
                  <div className="mt-3 flex h-14 items-end gap-1.5" aria-hidden="true">{[30, 52, 40, 70, 58, 88, 64].map((h, i) => <span key={i} className="flex-1 rounded-t-md" style={{ height: `${h}%`, background: i === 5 ? 'var(--lp-coral)' : 'var(--lp-indigo-soft)' }} />)}</div>
                </div>
              </div>
              <div className="lp-float d3 absolute left-[6%] top-[62%] hidden lg:block">
                <span className="lp-pill !py-2"><span className="lp-pill-dot !bg-[#f59e0b]" />Peak Milk Tin · only 3 left</span>
              </div>
            </div>
          </div>
        </section>

        {/* 3. marquee */}
        <div className="lp-marquee py-4" aria-label="What TrackOja does">
          <div className="lp-marquee-track">
            {[0, 1].map((copy) => (
              <ul key={copy} className="m-0 flex list-none items-center p-0" aria-hidden={copy === 1}>
                {MARQUEE.map((m) => <li key={m} className="flex items-center whitespace-nowrap px-6 text-[15px] font-semibold"><span className="mr-6 text-white/50">✦</span>{m}</li>)}
              </ul>
            ))}
          </div>
        </div>

        {/* 5. live demo */}
        <section className="lp-section scroll-mt-20" id="demo">
          <div className="lp-wrap">
            <div className="grid items-end gap-8 lg:grid-cols-[minmax(0,1fr)_auto]">
              <div className="lp-reveal">
                <Pill dot>Don't just take our word for it</Pill>
                <h2 className="lp-h2 mt-5">Make your next sale. <span className="lp-2nd">Right here.</span></h2>
                <p className="lp-lead mt-4 max-w-[560px]">A sample shop on the TrackOja sell screen. Tap products, change quantities, pick how they paid, and charge.</p>
              </div>
              <div className="lp-reveal relative flex flex-col items-start gap-2 lg:items-end">
                <span className="rounded-full bg-[var(--lp-coral)] px-3.5 py-1.5 text-[13px] font-bold text-white">● Live demo · no sign-up</span>
                {['Tap a product', 'Pick how they paid', 'Charge the sale'].map((s, i) => <span key={s} className="rounded-full border border-[var(--lp-line)] bg-white px-3.5 py-1.5 text-[13px] font-medium text-[var(--lp-ink-2)]"><b className="mr-1.5 text-[var(--lp-indigo)]">{i + 1}</b>{s}</span>)}
                <svg className="absolute -bottom-16 right-24 hidden h-16 w-24 lg:block" viewBox="0 0 96 64" fill="none" aria-hidden="true"><path d="M90 4C70 8 52 18 40 34c-6 8-10 16-12 24" stroke="#f2785c" strokeWidth="2.5" strokeLinecap="round" /><path d="M20 48l8 12 8-11" stroke="#f2785c" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
              </div>
            </div>
            <div className="lp-reveal mt-12"><LiveDemo /></div>
          </div>
        </section>

        {/* 6. connected */}
        <section className="lp-section scroll-mt-20 bg-[var(--lp-lav)]" id="features">
          <div className="lp-wrap">
            <div className="lp-reveal mx-auto max-w-[760px] text-center">
              <h2 className="lp-h2">The counter, the shelf and the books. <span className="lp-2nd">Connected.</span></h2>
              <p className="lp-lead mt-4">One sale updates all three.</p>
            </div>
            <div className="mt-14 grid gap-5 lg:grid-cols-3">
              {CONNECTED.map((c, i) => (
                <article key={c.id} className={`lp-card lp-reveal relative flex flex-col p-6 ${c.id === 'shelf' ? '!bg-[#f0efff]' : c.id === 'books' ? '!bg-[var(--lp-peach)]' : ''}`}>
                  {i > 0 && <span aria-hidden="true" className="absolute -left-[22px] top-1/2 z-10 hidden size-9 -translate-y-1/2 place-items-center rounded-full border border-[var(--lp-line)] bg-white text-[var(--lp-indigo)] shadow lg:grid">↻</span>}
                  <p className="m-0 text-[13px] font-bold uppercase tracking-[.08em] text-[var(--lp-indigo)]">{c.eyebrow}</p>
                  <div className="mt-4 min-h-[190px] rounded-2xl bg-white/80 p-4">
                    {c.id === 'counter' && <>
                      <p className="m-0 flex justify-between text-[13px] font-bold">Sale #001043 <span className="rounded-full bg-[#dcfce7] px-2 text-[11px] text-[#15803d]">Paid</span></p>
                      {[['Indomie Chicken (carton)', '₦11,500'], ['Coca-Cola 50cl × 3', '₦1,200']].map(([n, v]) => <p key={n} className="m-0 mt-2.5 flex justify-between text-[13px] text-[var(--lp-ink-2)]"><span>{n}</span><span className="font-semibold text-[var(--lp-ink)]">{v}</span></p>)}
                      <p className="m-0 mt-4 flex justify-between rounded-xl bg-[var(--lp-indigo)] px-3 py-2.5 text-[14px] font-bold text-white"><span>Transfer</span><span>₦12,700</span></p>
                    </>}
                    {c.id === 'shelf' && <>
                      {[['Coca-Cola 50cl', 46, 43], ['Indomie Chicken (carton)', 22, 21]].map(([n, a, b]) => <div key={n as string} className="mb-3"><p className="m-0 flex justify-between text-[13px]"><span>{n}</span><span className="text-[var(--lp-ink-3)]">{a} → <b className="text-[var(--lp-ink)]">{b}</b></span></p><span className="mt-1.5 block h-2 rounded-full bg-[var(--lp-indigo-soft)]"><span className="block h-2 rounded-full bg-[var(--lp-indigo)]" style={{ width: `${Math.round(((b as number) / 50) * 100)}%` }} /></span></div>)}
                      <p className="m-0 mt-4 flex items-center justify-between rounded-xl bg-[var(--lp-coral-soft)] px-3 py-2.5 text-[13px] font-semibold text-[#b4412a]"><span>Peak Milk Tin · only 3 left</span><span className="rounded-full bg-white px-2 py-0.5 text-[11px]">Restock</span></p>
                    </>}
                    {c.id === 'books' && <>
                      <p className="m-0 text-[12px] font-semibold uppercase tracking-wider text-[var(--lp-ink-3)]">Customers owe you</p>
                      <p className="m-0 text-[26px] font-extrabold tracking-tight">₦22,500</p>
                      <p className="m-0 mt-2 flex justify-between rounded-xl bg-white px-3 py-2 text-[13px]"><span>Mama Nkechi Stores</span><b>₦18,500</b></p>
                      <p className="m-0 mt-2 rounded-2xl rounded-bl-sm bg-[#dcf8c6] px-3 py-2 text-[12.5px] text-[#1f3d1c]">Hello Mama Nkechi, a reminder that ₦18,500 is still open at Ada Supermarket. Thank you!</p>
                    </>}
                  </div>
                  <h3 className="m-0 mt-5 text-[22px] font-extrabold tracking-[-0.03em]">{c.title}</h3>
                  <a href={c.href} className="mt-3 inline-flex items-center gap-1.5 text-[14px] font-semibold text-[var(--lp-indigo)] no-underline">{c.cta} <ArrowIcon /></a>
                </article>
              ))}
            </div>
          </div>
        </section>

        {/* 7. three parts of your day */}
        <section className="lp-section scroll-mt-20" id="story">
          <div className="lp-wrap">
            <div className="lp-reveal mx-auto mb-12 max-w-[760px] text-center">
              <h2 className="lp-h2">Three parts of your day. <span className="lp-2nd">One app that gets it.</span></h2>
            </div>
            <div className="space-y-8">
              {STORY.map((step, i) => (
                <article key={step.number} className="lp-stack-item" style={{ top: `${96 + i * 18}px` }}>
                  <div className={`lp-card grid items-center gap-8 overflow-hidden p-7 sm:p-10 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] ${i === 1 ? '!bg-[#f6f5ff]' : i === 2 ? '!bg-[#fff8f4]' : ''}`}>
                    <div className="relative">
                      <span aria-hidden="true" className="pointer-events-none absolute -left-2 -top-10 select-none text-[140px] font-extrabold leading-none tracking-[-0.06em] text-[var(--lp-indigo)]/[.07]">{step.number}</span>
                      <Pill>{step.number} · {step.label}</Pill>
                      <h3 className="lp-h2 mt-5 !text-[clamp(30px,3.6vw,46px)]">{step.title}</h3>
                      <p className="lp-lead mt-4">{step.copy}</p>
                      <ul className="m-0 mt-6 list-none space-y-3 p-0">
                        {step.bullets.map((b) => <li key={b} className="flex gap-3 text-[15px] text-[var(--lp-ink-2)]"><span className="grid size-6 shrink-0 place-items-center rounded-full bg-[var(--lp-indigo-soft)] text-[var(--lp-indigo)]"><IconCheck width={14} /></span>{b}</li>)}
                      </ul>
                      <div className="mt-7"><Cta to={step.cta.href} small>{step.cta.label}</Cta></div>
                    </div>
                    <div className="relative mx-auto w-full max-w-[300px]">
                      <div aria-hidden="true" className="absolute inset-[-14%] rounded-full border-[18px] border-[var(--lp-indigo)]/[.07]" />
                      <div aria-hidden="true" className="absolute -right-6 top-10 size-16 rotate-12 rounded-[20px] bg-[linear-gradient(135deg,#ffd3c4,#f2785c)] shadow-[0_20px_40px_-18px_rgba(242,120,92,.8)]" />
                      <Phone src={STORY_SCREENS[step.screen]} alt={`TrackOja on a phone: ${step.label.toLowerCase()}`} />
                      <div className="lp-float absolute -left-10 bottom-14 max-w-[220px]"><span className="lp-pill !items-start !rounded-2xl !py-2.5 !pl-3 text-left !text-[13px] !font-semibold !text-[var(--lp-ink)] shadow-lg"><span className="lp-pill-dot mt-1 shrink-0 !bg-[#22c55e]" />{step.toast}</span></div>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </div>
        </section>

        {/* 8. made for your shop */}
        <section className="lp-section scroll-mt-20 overflow-hidden bg-[var(--lp-lav)]" id="shops">
          <div className="lp-wrap">
            <div className="relative mx-auto max-w-[1080px]">
              <div aria-hidden="true" className="absolute left-1/2 top-[400px] hidden -translate-x-1/2 -translate-y-1/2 lg:block">
                {[300, 460, 620].map((d) => <span key={d} className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-dotted border-[var(--lp-indigo)]/20" style={{ width: d, height: d }} />)}
              </div>
              <div className="lp-reveal relative mx-auto max-w-[520px] pt-4 text-center lg:pt-[320px]">
                <Pill>Made for your shop</Pill>
                <h2 className="lp-h2 mt-5">Whatever you sell, <span className="lp-2nd">it fits your counter.</span></h2>
                <p className="lp-lead mt-4">Pick your kind of shop when you sign up, and TrackOja shows the right fields and labels for it.</p>
              </div>
              {/* the cards: orbiting on a computer, a swipeable row on a phone */}
              <div className="relative mt-10 flex snap-x gap-4 overflow-x-auto pb-4 lg:mt-0 lg:block lg:h-[260px] lg:overflow-visible">
                {SHOP_TYPES.map((t, i) => {
                  const pos = ['lg:-top-[470px] lg:left-[2%] lg:-rotate-6', 'lg:-top-[520px] lg:left-[22%] lg:rotate-3', 'lg:-top-[520px] lg:right-[22%] lg:-rotate-3', 'lg:-top-[470px] lg:right-[2%] lg:rotate-6',
                    'lg:-top-[250px] lg:left-[-2%] lg:rotate-3', 'lg:-top-[250px] lg:right-[-2%] lg:-rotate-3', 'lg:top-[10px] lg:left-[6%] lg:-rotate-3', 'lg:top-[40px] lg:left-[27%] lg:rotate-2',
                    'lg:top-[40px] lg:right-[27%] lg:-rotate-2', 'lg:top-[10px] lg:right-[6%] lg:rotate-3'][i];
                  return (
                    <button key={t.id} type="button" onClick={() => setShopId(t.id)} aria-pressed={shopId === t.id}
                      className={`lp-card w-[170px] shrink-0 snap-start overflow-hidden p-2 text-left transition hover:-translate-y-1 lg:absolute ${pos} ${shopId === t.id ? '!border-[var(--lp-indigo)] ring-4 ring-[var(--lp-indigo)]/15' : ''}`}>
                      <img src={shopPicture(t.id)} alt="" loading="lazy" className="block aspect-square w-full rounded-[20px] object-cover" />
                      <span className="block px-1.5 pb-1 pt-2 text-[13.5px] font-bold">{t.label}</span>
                      <span className="block px-1.5 pb-1.5 text-[12px] leading-snug text-[var(--lp-ink-3)]">{t.line}</span>
                    </button>
                  );
                })}
              </div>
              <div className="lp-card relative mx-auto mt-8 max-w-[560px] p-6 lg:mt-24" aria-live="polite">
                <p className="m-0 text-[13px] font-bold uppercase tracking-[.08em] text-[var(--lp-indigo)]">{shop.label}</p>
                <ul className="m-0 mt-3 list-none space-y-2.5 p-0">{shop.features.map((f) => <li key={f} className="flex gap-3 text-[15px]"><span className="grid size-6 shrink-0 place-items-center rounded-full bg-[var(--lp-coral-soft)] text-[var(--lp-coral)]"><IconCheck width={14} /></span>{f}</li>)}</ul>
              </div>
            </div>
          </div>
        </section>

        {/* 9. stories */}
        <section className="lp-section">
          <div className="lp-wrap">
            <div className="lp-reveal mx-auto max-w-[760px] text-center"><h2 className="lp-h2">From the people <span className="lp-2nd">behind the counter.</span></h2></div>
            <div className="lp-card lp-reveal mx-auto mt-10 max-w-[640px] border-dashed p-8 text-center">
              <p className="m-0 text-[20px] font-extrabold tracking-[-0.02em]">Your shop could be the first story here.</p>
              <p className="m-0 mt-2 text-[15px] text-[var(--lp-ink-2)]">Using TrackOja? Tell us what changed at your counter, and we may share it with other shopkeepers.</p>
              <a className="lp-ghost mt-5" href={`mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent('My TrackOja story')}`}>Share your story</a>
            </div>
          </div>
        </section>

        {/* 10. import */}
        <section className="lp-section bg-[var(--lp-peach)]">
          <div className="lp-wrap grid items-center gap-10 lg:grid-cols-2">
            <div className="lp-reveal">
              <Pill>Setting up</Pill>
              <h2 className="lp-h2 mt-5">Bring the products <span className="lp-2nd">you already sell.</span></h2>
              <p className="lp-lead mt-4">Fill in our Excel template or upload a CSV. You see every row before anything is saved.</p>
              <div className="mt-7 grid gap-3 sm:grid-cols-2">
                {[['Excel (.xlsx, .xls)', 'From our template'], ['CSV', 'From any spreadsheet'], ['One by one', 'Name, price, stock'], ['Scan to add', 'Unknown barcode? Add it there']].map(([a, b]) => (
                  <div key={a} className="lp-card !rounded-2xl p-4"><p className="m-0 text-[15px] font-bold">{a}</p><p className="m-0 text-[13px] text-[var(--lp-ink-3)]">{b}</p></div>
                ))}
              </div>
            </div>
            <div className="lp-card lp-reveal overflow-hidden">
              <div className="flex items-center justify-between border-b border-[var(--lp-line)] px-5 py-3"><b className="text-[14px]">products.xlsx</b><span className="text-[12px] text-[var(--lp-ink-3)]">Nothing is saved until you import</span></div>
              <table className="w-full border-collapse text-left text-[13px]">
                <thead><tr className="text-[var(--lp-ink-3)]">{['Name', 'Price', 'Stock', ''].map((h) => <th key={h} className="px-5 py-2.5 font-semibold">{h}</th>)}</tr></thead>
                <tbody>{[['Golden Penny Semovita 1kg', 4200, 14, true], ['Peak Milk Tin 400g', 3200, 31, true], ['Hollandia Yoghurt 1L', 2500, 14, true], ['Dettol Soap 110g', '', 40, false]].map(([n, p, s, ok]) => (
                  <tr key={n as string} className="border-t border-[var(--lp-line)]"><td className="px-5 py-2.5 font-medium">{n}</td><td className="px-5 py-2.5 tabular-nums">{p ? formatNaira(p as number) : '—'}</td><td className="px-5 py-2.5 tabular-nums">{s}</td>
                    <td className="px-5 py-2.5"><span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${ok ? 'bg-[#dcfce7] text-[#15803d]' : 'bg-[var(--lp-coral-soft)] text-[#b4412a]'}`}>{ok ? 'Ready' : 'Add a price'}</span></td></tr>
                ))}</tbody>
              </table>
              <div className="flex justify-end border-t border-[var(--lp-line)] px-5 py-3"><span className="rounded-full bg-[var(--lp-indigo)] px-4 py-2 text-[13px] font-bold text-white">Import 3 products</span></div>
            </div>
          </div>
        </section>

        {/* 11. showcase */}
        <section className="lp-section">
          <div className="lp-wrap space-y-24 sm:space-y-32">
            <div className="grid items-center gap-10 lg:grid-cols-2">
              <div className="lp-reveal">
                <Pill>Offline</Pill>
                <h2 className="lp-h2 mt-5">Internet off. <span className="lp-2nd">Business on.</span></h2>
                <p className="lp-lead mt-4">When the network drops, keep selling. Sales are kept on the phone and sent the moment you're back online, each one recorded once, even if it's sent twice.</p>
              </div>
              <div className="lp-reveal relative mx-auto w-full max-w-[290px]">
                <Phone src={phHome} alt="The TrackOja home screen on a phone" />
                <span className="lp-float absolute -right-8 top-16 rounded-full bg-[#16182b] px-3.5 py-2 text-[12px] font-bold text-white shadow-lg">● Offline · 2 sales waiting</span>
              </div>
            </div>
            <div className="grid items-center gap-10 lg:grid-cols-2">
              <div className="lp-reveal lg:order-2">
                <Pill>Your counter</Pill>
                <h2 className="lp-h2 mt-5">Works with <span className="lp-2nd">your counter setup.</span></h2>
                <p className="lp-lead mt-4">Start with just your phone. Add a barcode scanner, a receipt printer or a Moniepoint card terminal when you're ready.</p>
                <div className="mt-6 flex flex-wrap gap-2">{['Phone camera scanning', 'USB or Bluetooth barcode scanners', 'Receipt printers', 'Moniepoint card terminals'].map((x) => <span key={x} className="rounded-full border border-[var(--lp-line)] bg-white px-3.5 py-2 text-[13px] font-semibold">{x}</span>)}</div>
              </div>
              <div className="lp-reveal lg:order-1"><PosMockup className="scale-[.92]" /></div>
            </div>
            <div className="grid items-center gap-10 lg:grid-cols-2">
              <div className="lp-reveal">
                <Pill>Receipts</Pill>
                <h2 className="lp-h2 mt-5">See what your <span className="lp-2nd">customers receive.</span></h2>
                <div className="mt-6 inline-flex rounded-full bg-[var(--lp-lav)] p-1" role="tablist">
                  {([['printed', 'Printed receipt'], ['whatsapp', 'WhatsApp']] as const).map(([k, l]) => <button key={k} role="tab" type="button" aria-selected={receiptTab === k} onClick={() => setReceiptTab(k)} className={`rounded-full px-4 py-2 text-[14px] font-semibold ${receiptTab === k ? 'bg-white shadow' : 'text-[var(--lp-ink-3)]'}`}>{l}</button>)}
                </div>
                <p className="lp-lead mt-4">{receiptTab === 'printed' ? 'Print from your phone or computer to any printer it can use, including small receipt printers.' : "Send the receipt to the customer's WhatsApp in one tap, with your shop's name on it."}</p>
              </div>
              <div className="lp-reveal mx-auto w-full max-w-[340px]">
                {receiptTab === 'printed' ? (
                  <div className="lp-card !rounded-[10px] p-6 font-mono text-[12.5px]">
                    <p className="m-0 text-center font-sans text-[15px] font-extrabold">Ada Supermarket</p>
                    <p className="m-0 text-center text-[var(--lp-ink-3)]">Ikeja · Receipt #001043</p>
                    <div className="my-3 border-t border-dashed border-[var(--lp-line)]" />
                    {[['Indomie Chicken (carton)', '11,500'], ['Coca-Cola 50cl x3', '1,200'], ['Peak Milk Tin 400g', '3,200']].map(([n, v]) => <p key={n} className="m-0 flex justify-between py-0.5"><span>{n}</span><span>₦{v}</span></p>)}
                    <div className="my-3 border-t border-dashed border-[var(--lp-line)]" />
                    <p className="m-0 flex justify-between font-bold"><span>TOTAL</span><span>₦15,900</span></p>
                    <p className="m-0 flex justify-between"><span>Transfer</span><span>₦15,900</span></p>
                    <p className="m-0 mt-3 text-center text-[var(--lp-ink-3)]">Thank you for shopping with us</p>
                  </div>
                ) : (
                  <div className="rounded-[28px] bg-[#e7ddd3] p-5">
                    <div className="ml-auto max-w-[260px] rounded-2xl rounded-br-sm bg-[#dcf8c6] p-3 text-[13px] leading-relaxed text-[#1f3d1c] shadow-sm">
                      <b>Ada Supermarket</b><br />Receipt #001043<br />Indomie Chicken (carton) ₦11,500<br />Coca-Cola 50cl x3 ₦1,200<br />Peak Milk Tin 400g ₦3,200<br /><b>Total ₦15,900 · paid by transfer</b><br />Thank you!
                      <span className="mt-1 block text-right text-[10px] text-[#5b7a57]">15:06 ✓✓</span>
                    </div>
                  </div>
                )}
              </div>
            </div>
            <div className="lp-reveal">
              <div className="mx-auto max-w-[760px] text-center">
                <Pill>Phone, tablet and computer</Pill>
                <h2 className="lp-h2 mt-5">A bigger screen. <span className="lp-2nd">A bigger view of your shop.</span></h2>
                <p className="lp-lead mt-4">Sell at the counter on a computer, check today's sales on your phone. Same shop, same numbers.</p>
              </div>
              <div className="relative mx-auto mt-12 max-w-[980px]">
                <div className="rounded-[22px] bg-[#15172a] p-3 shadow-[0_50px_100px_-50px_rgba(22,24,43,.6)]"><img src={sellScreen} alt="The TrackOja sell screen on a computer" loading="lazy" className="block w-full rounded-[12px]" /></div>
                <div aria-hidden="true" className="mx-auto h-4 w-[108%] -translate-x-[3.7%] rounded-b-[24px] bg-[linear-gradient(180deg,#d9dbe8,#b9bcd0)]" />
                <div className="absolute -bottom-12 right-0 w-[19%] min-w-[96px] sm:right-6"><Phone src={phOwing} alt="Who owes you, on a phone" /></div>
              </div>
            </div>
          </div>
        </section>

        {/* 12. made for Nigeria */}
        <section className="lp-section bg-[var(--lp-navy)] text-white">
          <div className="lp-wrap">
            <div className="lp-reveal mx-auto max-w-[760px] text-center"><h2 className="lp-h2 !text-white">Made for Nigeria. <span className="!text-[#a5abff]">Built for how you sell.</span></h2></div>
            <div className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
              {FACTS.map((f, i) => (
                <div key={f.label} className="lp-reveal rounded-[24px] border border-white/10 bg-white/[.04] p-6">
                  <span className="text-[12px] font-semibold text-white/40">0{i + 1}</span>
                  <p className="m-0 mt-3 text-[48px] font-extrabold leading-none tracking-[-0.04em] text-[#a5abff]">{f.value}</p>
                  <p className="m-0 mt-3 text-[15px] font-bold">{f.label}</p>
                  <p className="m-0 mt-1 text-[13px] leading-relaxed text-white/60">{f.copy}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* 13. pricing */}
        <section className="lp-section scroll-mt-20" id="pricing">
          <div className="lp-wrap">
            <div className="lp-reveal mx-auto max-w-[760px] text-center">
              <h2 className="lp-h2">Simple plans. <span className="lp-2nd">Room to grow.</span></h2>
              {trialDays > 0 && <p className="lp-lead mt-4">Every plan starts with a {trialDays}-day free trial.</p>}
            </div>
            <div className="mt-8 flex flex-col items-center gap-2">
              <div className="inline-flex rounded-full bg-[var(--lp-lav)] p-1" role="group" aria-label="Billing period">
                {(['monthly', 'annual'] as const).map((cycle) => (
                  <button key={cycle} type="button" aria-pressed={billing === cycle} onClick={() => setBilling(cycle)}
                    className={`inline-flex h-10 items-center gap-2 rounded-full px-5 text-[14px] font-semibold ${billing === cycle ? 'bg-white shadow' : 'text-[var(--lp-ink-3)]'}`}>
                    {cycle === 'monthly' ? 'Monthly' : 'Yearly'}
                    {cycle === 'annual' && <span className="rounded-full bg-[#dcfce7] px-2 py-0.5 text-[11px] font-bold text-[#15803d]">{ANNUAL_SAVINGS_LABEL}</span>}
                  </button>
                ))}
              </div>
              <p className="m-0 text-[13px] text-[var(--lp-ink-3)]" aria-live="polite">{billingNote(billing)}</p>
            </div>

            {pricing.status === 'loading' && <p className="m-0 mt-10 text-center text-[14px] text-[var(--lp-ink-3)]" role="status">Loading plans…</p>}
            {pricing.status === 'ready' && (
              <div className={`mx-auto mt-10 grid gap-5 sm:grid-cols-2 ${pricing.plans.length <= 3 ? 'lg:max-w-[1040px] lg:grid-cols-3' : 'lg:grid-cols-4'}`}>
                {pricing.plans.map((plan) => {
                  const price = priceFor(plan, billing);
                  const saving = monthsFree(plan.monthlyPrice, plan.annualPrice);
                  const struck = billing === 'annual' && plan.monthlyPrice != null && saving > 0 ? formatNaira(plan.monthlyPrice * 12) : null;
                  return (
                    <article key={plan.id} className={`lp-card relative flex flex-col p-7 ${plan.featured ? '!border-[var(--lp-indigo)] ring-4 ring-[var(--lp-indigo)]/10' : ''}`}>
                      {plan.featured && <span className="absolute -top-3 left-7 rounded-full bg-[var(--lp-coral)] px-3 py-1 text-[12px] font-bold text-white">Most popular</span>}
                      <h3 className="m-0 text-[20px] font-extrabold tracking-[-0.02em]">{plan.name}</h3>
                      {plan.description && <p className="m-0 mt-1 text-[14px] text-[var(--lp-ink-2)]">{plan.description}</p>}
                      <p className="m-0 mt-5 flex flex-wrap items-baseline gap-2">
                        {struck && <s className="text-[15px] text-[var(--lp-ink-3)]">{struck}</s>}
                        <span className="text-[34px] font-extrabold tracking-[-0.03em] tabular-nums">{price.amount}</span>
                        {price.suffix && <span className="text-[14px] text-[var(--lp-ink-3)]">{price.suffix}</span>}
                      </p>
                      <p className="m-0 mt-1 text-[13px] text-[var(--lp-ink-3)]">{plan.userLimit}{billing === 'annual' && saving > 0 && <span className="font-semibold text-[#15803d]"> · save {saving} months</span>}</p>
                      <ul className="m-0 mt-6 flex-1 list-none space-y-2.5 border-t border-[var(--lp-line)] p-0 pt-6">
                        {visiblePricingFeatures(plan.features).map((f) => <li key={f.key ?? f.label} className="flex gap-2.5 text-[14px] text-[var(--lp-ink-2)]"><span className="mt-0.5 shrink-0 text-[var(--lp-indigo)]"><IconCheck width={16} /></span>{f.label}</li>)}
                      </ul>
                      {plan.onboardingNote && <p className="m-0 mt-4 rounded-xl bg-[var(--lp-lav)] px-3 py-2 text-[12.5px] text-[var(--lp-ink-2)]">{plan.onboardingNote}</p>}
                      <div className="mt-6">
                        {plan.ctaHref.startsWith('mailto:') ? <a className="lp-ghost w-full justify-center" href={plan.ctaHref}>{plan.ctaLabel}</a>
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
                  ? <>We couldn't load our plans, so no price is shown here rather than one that may be out of date. Email <a className="font-semibold text-[var(--lp-indigo)]" href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> and we'll confirm current pricing.</>
                  : <>No plans are published right now. Please check back shortly.</>}
              </p>
            )}
          </div>
        </section>

        {/* 14. FAQ */}
        <section className="lp-section scroll-mt-20 bg-[var(--lp-lav)]" id="faq">
          <div className="lp-wrap grid gap-10 lg:grid-cols-[minmax(0,.8fr)_minmax(0,1.2fr)]">
            <div className="lp-reveal"><h2 className="lp-h2">Questions <span className="lp-2nd">shopkeepers ask.</span></h2><p className="lp-lead mt-4">Something else? Email <a className="font-semibold text-[var(--lp-indigo)]" href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.</p></div>
            <div className="lp-reveal space-y-3">
              {FAQ.map((f) => (
                <details key={f.q} className="lp-card group !rounded-2xl px-6 py-4 [&_summary::-webkit-details-marker]:hidden">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-[16px] font-bold">{f.q}<span className="grid size-8 shrink-0 place-items-center rounded-full bg-[var(--lp-lav)] text-[18px] text-[var(--lp-indigo)] transition group-open:rotate-45">+</span></summary>
                  <p className="m-0 mt-3 text-[15px] leading-relaxed text-[var(--lp-ink-2)]">{f.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* 15. final call */}
        <section className="lp-section">
          <div className="lp-wrap">
            <div className="lp-reveal relative overflow-hidden rounded-[36px] bg-[linear-gradient(120deg,#4a52e0,#7c5cf0_55%,#f2785c)] px-6 py-16 text-center text-white sm:py-20">
              <div aria-hidden="true" className="lp-dots absolute inset-0 opacity-40 [filter:invert(1)]" />
              <h2 className="lp-h2 relative !text-white">Start selling today.</h2>
              <p className="lp-lead relative mx-auto mt-4 max-w-[520px] !text-white/85">Set up your shop in minutes. Free to start, no card needed.</p>
              <div className="relative mt-8 flex flex-wrap justify-center gap-3">
                <Link to="/signup" className="lp-cta !bg-white !text-[var(--lp-ink)]">Start free<span className="lp-cta-arrow !bg-[var(--lp-ink)] !text-white"><ArrowIcon /></span></Link>
                <InstallAppAction className="lp-ghost !border-white/40 !bg-white/10 !text-white" label="Install on your phone" />
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* 16. footer */}
      <footer className="overflow-hidden bg-[var(--lp-navy)] text-white">
        <div className="lp-wrap grid gap-10 pb-10 pt-16 sm:grid-cols-2 lg:grid-cols-[1.4fr_1fr_1fr_1fr]">
          <div>
            <span className="flex items-center gap-2.5"><BrandMark className="size-9" /><span className="text-[19px] font-extrabold tracking-[-0.03em]">{APP_NAME}</span></span>
            <p className="m-0 mt-4 max-w-[320px] text-[14px] leading-relaxed text-white/60">On your phone, tablet and computer. Wherever business takes you.</p>
            <a href={`mailto:${CONTACT_EMAIL}`} className="mt-4 inline-block text-[14px] font-semibold text-[#a5abff] no-underline">{CONTACT_EMAIL}</a>
          </div>
          <nav aria-label="Product" className="flex flex-col gap-2.5 text-[14px]"><p className="m-0 mb-1 font-bold">Product</p>{NAV_LINKS.map((l) => <a key={l.href} href={l.href} className="text-white/60 no-underline hover:text-white">{l.label}</a>)}</nav>
          <nav aria-label="Account" className="flex flex-col gap-2.5 text-[14px]"><p className="m-0 mb-1 font-bold">Account</p>
            <Link to="/signup" className="text-white/60 no-underline hover:text-white">Start free</Link><Link to="/login" className="text-white/60 no-underline hover:text-white">Sign in</Link><Link to="/forgot-password" className="text-white/60 no-underline hover:text-white">Reset password</Link></nav>
          <nav aria-label="Company" className="flex flex-col gap-2.5 text-[14px]"><p className="m-0 mb-1 font-bold">Company</p>
            <Link to="/privacy" className="text-white/60 no-underline hover:text-white">Privacy</Link><Link to="/terms" className="text-white/60 no-underline hover:text-white">Terms</Link>
            <a href={`mailto:${CONTACT_EMAIL}`} className="text-white/60 no-underline hover:text-white">Contact</a></nav>
        </div>
        <div aria-hidden="true" className="lp-wrap select-none overflow-hidden pb-6 text-center text-[clamp(72px,17vw,240px)] font-extrabold leading-[.9] tracking-[-0.06em] text-[#4a52e0]/25">{APP_NAME}</div>
        <div className="lp-wrap flex flex-col gap-1 border-t border-white/10 py-6 text-[13px] text-white/50 sm:flex-row sm:justify-between">
          <p className="m-0">© {new Date().getFullYear()} {APP_NAME} by {COMPANY_NAME}. All rights reserved.</p>
          <p className="m-0">Made with care. Built for your business.</p>
        </div>
      </footer>
    </div>
  );
}
