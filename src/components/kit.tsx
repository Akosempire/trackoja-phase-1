/**
 * Usetally POS design kit: the small set of building blocks every rebuilt screen
 * uses, so spacing, radius and colour stay identical across the app.
 *
 *  - quiet neutral page, cards separated by 1px borders (no shadows)
 *  - one indigo accent for actions; colour otherwise only means state
 *  - Geist for text, Geist Serif for page titles, Geist Mono for labels and codes
 */
import type { ReactNode, HTMLAttributes } from 'react';
import { Link } from '../routes/nav';
import { useInDrawer } from '../routes/nav';

export const cn = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(' ');

/** Button look as a class string, for <button>, <Link> and <a> alike. */
export function btn(variant: 'primary' | 'outline' | 'ghost' | 'danger' | 'soft' = 'primary', size: 'sm' | 'md' | 'lg' = 'md') {
  return cn(
    'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md font-medium no-underline transition-colors',
    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-50',
    size === 'sm' && 'h-[30px] px-2.5 text-[13px]',
    size === 'md' && 'h-[34px] px-3.5 text-[13px] max-sm:h-11',
    size === 'lg' && 'h-10 px-4 text-sm max-sm:h-12',
    variant === 'primary' && 'bg-brand text-white hover:bg-brand-hover',
    variant === 'outline' && 'border border-line-strong bg-surface text-ink hover:border-ink-3/40 hover:bg-hover',
    variant === 'ghost' && 'bg-transparent text-ink-2 hover:bg-hover hover:text-ink',
    variant === 'soft' && 'bg-brand-soft text-brand-ink hover:bg-brand-soft/70',
    variant === 'danger' && 'bg-danger-soft text-danger hover:bg-danger-soft/70',
  );
}

export const inputClass = 'block h-[34px] w-full min-w-0 rounded-md border border-line-strong bg-surface px-2.5 text-[13px] text-ink placeholder:text-ink-3 focus:border-brand focus:outline-none focus:ring-3 focus:ring-brand-soft max-sm:h-11 max-sm:text-base';

export function Page({ children, width = 'page', className }: { children: ReactNode; width?: 'page' | 'wide' | 'form'; className?: string }) {
  // in the side drawer the drawer sets the width; keep the 20px sides
  if (useInDrawer()) return <div className={cn('w-full px-5 pb-10 pt-5 sm:px-6', className)}>{children}</div>;
  return (
    <div className={cn('mx-auto w-full px-5 pb-28 pt-6 sm:px-6 lg:px-8 lg:pb-10 lg:pt-8',
      width === 'page' && 'max-w-[1120px]', width === 'wide' && 'max-w-[1440px]', width === 'form' && 'max-w-[760px]', className)}>
      {children}
    </div>
  );
}

export function PageHeader({ title, subtitle, eyebrow, actions }: { title: ReactNode; subtitle?: ReactNode; eyebrow?: ReactNode; actions?: ReactNode }) {
  const inDrawer = useInDrawer();
  return (
    <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between lg:mb-8">
      <div className="min-w-0 flex-1">
        {eyebrow && <p className="mb-2 font-mono text-[11px] font-medium uppercase tracking-[.08em] text-ink-3">{eyebrow}</p>}
        <h1 className={cn('page-title m-0 text-balance font-serif font-normal tracking-[-0.01em] text-ink', inDrawer ? 'text-[30px] leading-[36px]' : 'text-[34px] leading-[40px] sm:text-[44px] sm:leading-[52px]')}>{title}</h1>
        {subtitle && <p className="mt-1.5 text-sm text-ink-2">{subtitle}</p>}
      </div>
      {actions && <div className="page-actions -mx-5 flex items-center gap-2 overflow-x-auto px-5 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0">{actions}</div>}
    </div>
  );
}

export function Card({ children, className, padded = true, ...rest }: { children: ReactNode; className?: string; padded?: boolean } & HTMLAttributes<HTMLElement>) {
  return <section className={cn('min-w-0 rounded-lg border border-line bg-surface', padded && 'p-4 sm:p-5', className)} {...rest}>{children}</section>;
}

export function CardHead({ title, hint, action }: { title: ReactNode; hint?: ReactNode; action?: ReactNode }) {
  return (
    <div className="card-head mb-4 flex items-center justify-between gap-3">
      <div className="min-w-0">
        <h2 className="m-0 text-[14px] font-medium leading-5 text-ink">{title}</h2>
        {hint && <p className="mt-0.5 text-[13px] text-ink-3">{hint}</p>}
      </div>
      {action}
    </div>
  );
}

export function Stat({ label, value, hint, tone }: { label: ReactNode; value: ReactNode; hint?: ReactNode; tone?: 'warn' | 'danger' | 'success' }) {
  return (
    <div className="min-w-0 rounded-lg border border-line bg-surface p-4 sm:px-5">
      <p className="m-0 font-mono text-[11px] font-medium uppercase leading-4 tracking-[.08em] text-ink-3">{label}</p>
      <p className={cn('m-0 mt-2.5 truncate text-[22px] font-medium tracking-[-0.02em] tabular-nums leading-7 text-ink sm:text-[26px] sm:leading-8',
        tone === 'warn' && 'text-warn-ink', tone === 'danger' && 'text-danger', tone === 'success' && 'text-success-ink')}>{value}</p>
      {hint && <p className="m-0 mt-1 text-xs text-ink-3">{hint}</p>}
    </div>
  );
}

export function Pill({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'brand' | 'success' | 'warn' | 'danger' }) {
  return (
    <span className={cn('inline-flex h-5 items-center gap-1 whitespace-nowrap rounded-xs border px-1.5 font-mono text-[10.5px] font-medium uppercase leading-none tracking-[.06em]',
      tone === 'neutral' && 'border-line-strong bg-tray text-ink-2', tone === 'brand' && 'border-brand-line bg-brand-soft text-brand-ink',
      tone === 'success' && 'border-success/30 bg-success-soft text-success-ink', tone === 'warn' && 'border-warn/35 bg-warn-soft text-warn-ink',
      tone === 'danger' && 'border-danger/30 bg-danger-soft text-danger')}>{children}</span>
  );
}

export function Empty({ title, body, action }: { title: ReactNode; body?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center rounded-lg border border-dashed border-line-strong px-6 py-8 text-center">
      <p className="m-0 text-sm font-medium text-ink">{title}</p>
      {body && <p className="m-0 mt-1 max-w-sm text-[13px] text-ink-3">{body}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Avatar({ name, className }: { name: string; className?: string }) {
  const letters = name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';
  return <span aria-hidden="true" className={cn('inline-flex size-9 shrink-0 items-center justify-center rounded-full border border-line-strong bg-tray font-mono text-[11px] font-medium text-ink-2', className)}>{letters}</span>;
}

export function RowLink({ to, children, className }: { to: string; children: ReactNode; className?: string }) {
  return <Link to={to} className={cn('flex items-center gap-3 px-4 py-3 text-inherit no-underline transition-colors hover:bg-subtle sm:px-5', className)}>{children}</Link>;
}
