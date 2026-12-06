import type { ComponentType, ReactNode, SVGProps } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRightIcon } from '../icons';

export type AttentionTone = 'danger' | 'warning' | 'info' | 'ok' | 'muted';

export interface AttentionItem {
  id: string;
  tone: AttentionTone;
  /** What is wrong, in a few words. */
  title: ReactNode;
  /** The context needed to judge it: counts, time range, names. */
  meta?: ReactNode;
  /** What the operator can do about it. */
  action?: ReactNode;
  /** Makes the whole row a link, shown with an icon chip and a chevron like the shop's home */
  to?: string;
  icon?: ComponentType<SVGProps<SVGSVGElement> & { width?: number; height?: number }>;
}

const CHIP: Record<AttentionTone, string> = {
  danger: 'var(--color-danger)', warning: 'var(--color-warning)', info: 'var(--color-pay-transfer)', ok: 'var(--color-success)', muted: 'var(--color-pay-other)',
};

const DOT: Record<AttentionTone, string> = {
  danger: 'bg-danger', warning: 'bg-warn', info: 'bg-brand', ok: 'bg-success', muted: 'bg-ink-3',
};

/**
 * A queue of things that need a decision.
 *
 * Each row carries its own action, so the screen answers "what do I do about
 * this" in the same place it says "this is wrong". Deliberately dense: a queue
 * of six should be readable without scrolling.
 */
export function AttentionList({ items }: { items: AttentionItem[] }) {
  return (
    <ul className={items.some((item) => item.to) ? 'm-0 list-none p-0' : 'm-0 list-none divide-y divide-line p-0'}>
      {items.map((item) => item.to ? (
        <li key={item.id}>
          <Link to={item.to} className="-mx-1 flex min-h-12 items-center gap-3 rounded-lg px-1 py-2.5 text-inherit no-underline hover:bg-subtle">
            {item.icon && <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg" style={{ color: CHIP[item.tone], background: `color-mix(in srgb, ${CHIP[item.tone]} 12%, transparent)` }} aria-hidden="true"><item.icon width={16} height={16} /></span>}
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold text-ink">{item.title}</span>
              {item.meta && <span className="block text-xs text-ink-3">{item.meta}</span>}
            </span>
            <ChevronRightIcon width={16} height={16} className="shrink-0 text-ink-3" aria-hidden="true" />
          </Link>
        </li>
      ) : (
        <li className={`flex items-start gap-3 py-3 first:pt-0 last:pb-0`} key={item.id}>
          <span className={`mt-1.5 size-2 shrink-0 rounded-full ${DOT[item.tone]}`} aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <p className="m-0 text-sm font-medium text-ink">{item.title}</p>
            {item.meta && <p className="m-0 mt-0.5 text-[13px] text-ink-3">{item.meta}</p>}
          </div>
          {item.action && <div className="shrink-0">{item.action}</div>}
        </li>
      ))}
    </ul>
  );
}

/**
 * Shown in place of the queue when nothing needs attention.
 *
 * One line rather than a large empty panel: an oversized empty state reads as
 * missing information, and this one is genuinely good news.
 */
export function HealthyStrip({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-start gap-3 rounded-lg bg-success-soft px-4 py-3 text-[13px] text-success-ink" role="status">
      <span className="mt-1.5 size-2 shrink-0 rounded-full bg-success" aria-hidden="true" />
      <span className="min-w-0">{children}</span>
    </div>
  );
}
