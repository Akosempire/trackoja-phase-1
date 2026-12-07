import type { ReactNode } from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import { Tick02Icon } from '@hugeicons/core-free-icons';
import { ThemeSelect } from './ThemeSelect';
import { InstallAppAction } from './InstallAppAction';
import { APP_NAME } from '../config/brand';
import { BrandMark } from './BrandMark';
import { btn, cn } from './kit';
import shopPhoto from '../assets/auth-shop-photo.webp';

/** Square brand mark plus product name. Shared by the auth, welcome, onboarding and landing screens. */
export function BrandLockup({ size = 'md', className, onDark = false }: { size?: 'sm' | 'md'; className?: string; onDark?: boolean }) {
  return (
    <span className={cn('inline-flex items-center gap-2.5', className)}>
      <BrandMark className={size === 'md' ? 'size-9' : 'size-8'} tone={onDark ? 'light' : 'brand'} />
      <span className={cn('font-semibold tracking-tight', onDark ? 'text-white' : 'text-ink', size === 'md' ? 'text-[18px]' : 'text-[16px]')}>{APP_NAME}</span>
    </span>
  );
}

/** Inline status message inside an auth card. */
export function AuthNotice({ tone = 'error', children }: { tone?: 'error' | 'success'; children: ReactNode }) {
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={cn('mb-5 rounded-md px-3.5 py-2.5 text-[13px] leading-5',
      tone === 'error' ? 'bg-danger-soft text-danger' : 'bg-success-soft text-success-ink')}>
      {children}
    </div>
  );
}

/** Class for the full-width primary action in an auth card. */
export const authSubmitClass = 'btn-lg w-full';

const PROMISES = [
  { title: 'Sell faster', body: 'Search or scan products and take cash, card or transfer in a few taps.' },
  { title: 'Track stock', body: 'Stock moves with every sale, and low items are flagged before you run out.' },
  { title: 'Know your profit', body: 'See daily sales, payments and estimated profit for every store.' },
];

/**
 * Page frame for signed-out screens: grey canvas, centred content and, on wide
 * screens, a calm brand panel on the left.
 */
export function AuthFrame({ children, panel = true }: { children: ReactNode; panel?: boolean }) {
  return (
    <div className={cn('min-h-dvh bg-canvas text-ink', panel && 'lg:grid lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]')}>
      {panel && (
        <aside className="sticky top-0 hidden h-dvh overflow-hidden bg-[#050608] text-white lg:block">
          {/* a real shopkeeper at his counter, with the words on a dark fade at the bottom */}
          <img src={shopPhoto} alt="A shopkeeper smiling behind his counter" className="absolute inset-0 h-full w-full object-cover object-[50%_25%]" />
          <div aria-hidden="true" className="absolute inset-0 bg-[linear-gradient(180deg,rgb(5_6_8/.55)_0%,rgb(5_6_8/0)_22%,rgb(5_6_8/0)_45%,rgb(5_6_8/.92)_78%,#050608_100%)]" />
          <div className="relative flex h-full flex-col px-12 py-10 xl:px-16">
            <BrandLockup onDark />
            <div className="mt-auto max-w-[480px]">
              <h2 className="m-0 font-serif text-[36px] font-normal leading-[42px] tracking-[-0.01em] text-white">The simple way to run your shop.</h2>
              <p className="m-0 mt-3 text-[15px] leading-6 text-white/75">Sales, stock and staff in one place, on the phone you already use.</p>
              <ul className="m-0 mt-6 flex list-none flex-wrap gap-2 p-0">
                {PROMISES.map(item => (
                  <li key={item.title} title={item.body} className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/10 px-3 py-1.5 text-[13px] text-white/90 backdrop-blur">
                    <HugeiconsIcon icon={Tick02Icon} size={14} strokeWidth={2} className="text-[#f5a524]" aria-hidden="true" />
                    {item.title}
                  </li>
                ))}
              </ul>
              <p className="m-0 mt-8 text-[13px] text-white/50">Built for small shops and growing businesses.</p>
            </div>
          </div>
        </aside>
      )}
      <div className="flex min-h-dvh min-w-0 flex-col items-center px-4 py-8 sm:px-6 sm:py-12">
        <div className={cn('mb-8 flex w-full justify-center', panel && 'lg:hidden')}><BrandLockup /></div>
        <div className="flex w-full flex-1 flex-col items-center sm:justify-center">{children}</div>
        <div className="mt-8 flex w-full max-w-[420px] flex-wrap items-center justify-between gap-3">
          <InstallAppAction className={btn('ghost', 'sm')} label={`Install ${APP_NAME}`} />
          <ThemeSelect />
        </div>
      </div>
    </div>
  );
}

interface AuthLayoutProps {
  title: string;
  subtitle?: string;
  children: ReactNode;
  footer?: ReactNode;
}

export function AuthLayout({ title, subtitle, children, footer }: AuthLayoutProps) {
  return (
    <AuthFrame>
      <main className="w-full max-w-[420px]">
        <div className="rounded-2xl border border-line bg-surface p-6 shadow-card sm:p-8">
          <h1 className="m-0 text-ink font-serif font-normal tracking-[-0.01em] text-[30px] leading-[36px] sm:text-[40px] sm:leading-[48px] text-balance">{title}</h1>
          {subtitle && <p className="m-0 mt-1.5 text-sm leading-5 text-ink-2">{subtitle}</p>}
          <div className="mt-6 [&_input.form-input]:h-11 [&_input.form-input]:text-[15px] [&_.form-input-reveal]:size-10">{children}</div>
        </div>
        {footer && (
          <div className="mt-5 text-center text-sm text-ink-2 [&_a]:font-semibold [&_a]:text-brand-ink [&_a]:no-underline [&_a:hover]:underline">
            {footer}
          </div>
        )}
      </main>
    </AuthFrame>
  );
}
