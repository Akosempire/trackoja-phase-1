import type { ReactNode } from 'react';
import { AlertIcon } from '../icons';

export type StateVariant = 'empty' | 'error' | 'denied' | 'unavailable';

interface StateBlockProps {
  variant?: StateVariant;
  title: string;
  body?: ReactNode;
  actions?: ReactNode;
  centred?: boolean;
  compact?: boolean;
}

/**
 * One component for the four ways a panel can legitimately have nothing to show.
 *
 * `unavailable` is deliberate: when a capability is not configured or not
 * instrumented, the honest answer is "Not configured", not a zero that looks like
 * a healthy measurement.
 */
export function StateBlock({ variant = 'empty', title, body, actions, centred, compact }: StateBlockProps) {
  const classes = ['state-block', `state-${variant}`, centred ? 'is-centred' : '', compact ? 'is-compact' : '',
    // full-size states sit in a dashed box, as in the reference; compact ones stay inline in a row
    'flex flex-col items-start gap-1', compact ? 'py-2' : 'rounded-lg border border-dashed border-line-strong px-5 py-6', centred && 'items-center text-center'].filter(Boolean).join(' ');
  return (
    <div className={classes} role={variant === 'error' ? 'alert' : undefined}>
      {(variant === 'error' || variant === 'denied' || variant === 'unavailable') && (
        <span className={`state-icon mb-2 inline-flex size-9 items-center justify-center rounded-full ${variant === 'error' ? 'bg-danger-soft text-danger' : 'bg-tray text-ink-2'}`} aria-hidden="true">
          <AlertIcon width={18} height={18} />
        </span>
      )}
      <p className="state-title m-0 text-sm font-medium text-ink">{title}</p>
      {body && <p className="state-body m-0 max-w-md text-[13px] text-ink-3">{body}</p>}
      {actions && <div className="state-actions mt-3 flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

interface SectionStateProps {
  loading?: boolean;
  error?: string | null;
  /** Rendered instead of `children` when the data source is absent. */
  unavailable?: string | null;
  empty?: boolean;
  emptyTitle?: string;
  emptyBody?: ReactNode;
  emptyActions?: ReactNode;
  onRetry?: () => void;
  children: ReactNode;
}

/**
 * The loading / error / unavailable / empty ladder, wrapped so a section cannot
 * accidentally skip a state. Loading uses geometry-preserving skeletons.
 */
export function SectionState({
  loading,
  error,
  unavailable,
  empty,
  emptyTitle = 'Nothing here yet',
  emptyBody,
  emptyActions,
  onRetry,
  children,
}: SectionStateProps) {
  if (loading) {
    return (
      <div className="skeleton-inline space-y-3 py-2" role="status" aria-label="Loading">
        <span className="skeleton block h-12 animate-pulse rounded-lg bg-tray" />
        <span className="skeleton block h-12 animate-pulse rounded-lg bg-tray" />
        <span className="skeleton block h-12 w-2/3 animate-pulse rounded-lg bg-tray" />
      </div>
    );
  }

  if (error) {
    return (
      <StateBlock
        variant="error"
        title="Could not load this"
        body={error}
        actions={
          onRetry && (
            <button type="button" className="btn btn-outline btn-sm inline-flex h-8 items-center rounded-md border border-line-strong bg-surface px-3 text-[13px] font-semibold text-ink" onClick={onRetry}>
              <span className="btn-label">Try again</span>
            </button>
          )
        }
      />
    );
  }

  if (unavailable) {
    return <StateBlock variant="unavailable" title="Not configured" body={unavailable} />;
  }

  if (empty) {
    return <StateBlock variant="empty" title={emptyTitle} body={emptyBody} actions={emptyActions} />;
  }

  return <>{children}</>;
}
