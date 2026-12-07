// /demo: the working sample sell screen on its own page, so the landing page stays short.
import { Link } from '../../routes/nav';
import { BrandMark } from '../../components/BrandMark';
import { APP_NAME } from '../../config/brand';
import { LiveDemo } from './LiveDemo';
import './landing.css';

const STEPS = ['Tap a product', 'Pick how they paid', 'Charge'];

export default function DemoPage() {
  return (
    <div className="lp min-h-dvh">
      <header className="lp-header">
        <div className="lp-wrap flex items-center justify-between gap-4">
          <Link to="/" className="group flex items-center gap-2.5 no-underline" aria-label={`${APP_NAME} home`}>
            <span className="transition duration-300 group-hover:-rotate-6 group-hover:scale-110"><BrandMark className="size-9" /></span>
            <span className="text-[19px] font-semibold tracking-[-0.02em] text-[var(--lp-ink)]">{APP_NAME}</span>
          </Link>
          <div className="flex items-center gap-2">
            <Link to="/" className="hidden px-3 text-[14px] font-semibold no-underline transition hover:text-[var(--lp-brand)] sm:inline">Back to home</Link>
            <Link to="/signup" className="lp-cta sm">Start free<span className="lp-cta-arrow"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 8h10M9 4l4 4-4 4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg></span></Link>
          </div>
        </div>
      </header>

      <main className="pb-20 pt-8 sm:pt-12">
        <div className="lp-wrap">
          <div className="grid items-end gap-6 lg:grid-cols-[minmax(0,1fr)_auto]">
            <div className="lp-fade max-w-[620px]">
              <p className="lp-label m-0 mb-4">Live demo · no sign-up</p>
              <h1 className="lp-h2">Go on, <span className="lp-brandtext">make a sale.</span></h1>
              <p className="lp-lead mt-5">This is the real sell screen with a sample shop. Tap a few products, pick how they paid, and charge. Watch the stock go down.</p>
            </div>
            <ol className="m-0 flex list-none flex-wrap gap-2 p-0 lg:flex-col lg:items-end">
              {STEPS.map((s, i) => (
                <li key={s} className="lp-pop rounded-full border border-[var(--lp-line)] bg-white px-3.5 py-1.5 text-[13px] font-medium text-[var(--lp-ink-2)]" style={{ animationDelay: `${150 + i * 90}ms` }}>
                  <b className="mr-1.5 text-[var(--lp-brand)]">{i + 1}</b>{s}
                </li>
              ))}
            </ol>
          </div>
          <div className="lp-fade mt-10" style={{ animationDelay: '200ms' }}><LiveDemo /></div>
          <div className="mt-12 flex flex-col items-center gap-3 text-center">
            <p className="lp-h3 m-0">Like how that felt?</p>
            <p className="m-0 text-[15px] text-[var(--lp-ink-2)]">Set up your own shop in minutes. No card needed to start.</p>
            <div className="mt-3 flex flex-wrap justify-center gap-3">
              <Link to="/signup" className="lp-cta">Start free<span className="lp-cta-arrow"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 8h10M9 4l4 4-4 4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg></span></Link>
              <Link to="/" className="lp-ghost">Back to home</Link>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
