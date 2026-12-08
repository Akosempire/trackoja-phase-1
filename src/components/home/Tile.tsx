// A bordered icon square with a mono label and a value beside it, for the
// identity header at the top of both home screens ("CASH TAKEN  ₦53,940").
import type { ComponentType, ReactNode } from 'react';
import { Link } from '../../routes/nav';
import { cn } from '../kit';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the shop and platform icon sets have different prop types
type AnyIcon = ComponentType<any>;

export function Tile({ icon: Icon, label, value, to, tone }: { icon: AnyIcon; label: string; value: ReactNode; to?: string; tone?: 'ok' | 'warn' | 'danger' }) {
  const body = (
    <>
      <span className={cn('inline-flex size-9 shrink-0 items-center justify-center rounded-lg border border-line bg-surface sm:size-14',
        tone === 'ok' ? 'text-success' : tone === 'warn' ? 'text-warn-ink' : tone === 'danger' ? 'text-danger' : 'text-ink-2')} aria-hidden="true">
        <Icon width={18} height={18} />
      </span>
      <span className="min-w-0">
        <span className="label-mono block truncate">{label}</span>
        <span className={cn('mt-0.5 block truncate text-sm text-ink', to && 'underline decoration-line-strong underline-offset-4 group-hover:decoration-ink')}>{value}</span>
      </span>
    </>
  );
  return to
    ? <Link to={to} className="group flex min-w-0 items-center gap-2.5 text-inherit no-underline sm:gap-3.5">{body}</Link>
    : <div className="flex min-w-0 items-center gap-2.5 sm:gap-3.5">{body}</div>;
}
