import type { ReactNode } from 'react';

export type BadgeTone =
  | 'neutral'
  | 'brand'
  | 'success'
  | 'warning'
  | 'danger'
  | 'info'
  | 'workspace'
  | 'outline';

interface BadgeProps {
  tone?: BadgeTone;
  /** Adds a filled dot, for statuses where colour alone should not carry meaning. */
  dot?: boolean;
  children: ReactNode;
  className?: string;
}

export function Badge({ tone = 'neutral', dot, children, className }: BadgeProps) {
  const look: Record<BadgeTone, string> = {
    neutral: 'border-line-strong bg-tray text-ink-2', brand: 'border-brand-line bg-brand-soft text-brand-ink', success: 'border-success/30 bg-success-soft text-success-ink',
    warning: 'border-warn/35 bg-warn-soft text-warn-ink', danger: 'border-danger/30 bg-danger-soft text-danger', info: 'border-brand-line bg-brand-soft text-brand-ink',
    workspace: 'border-line-strong bg-tray text-ink', outline: 'border-line-strong text-ink-2',
  };
  const classes = ['badge', `badge-${tone}`, 'inline-flex h-5 items-center gap-1.5 whitespace-nowrap rounded-xs border px-1.5 font-mono text-[10.5px] font-medium uppercase leading-none tracking-[.06em]', look[tone], className].filter(Boolean).join(' ');
  return (
    <span className={classes}>
      {dot && <span className="badge-dot size-1.5 rounded-full bg-current" aria-hidden="true" />}
      {children}
    </span>
  );
}
