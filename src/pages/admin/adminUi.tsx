// Small pieces shared by the /admin pages.
import { useCallback, useEffect, useState } from 'react';
import { Pill } from '../../components/kit';
import { humaniseToken } from '../../utils/format';
import { errorMessage } from '../../utils/errors';

/** Load something once (and again on reload()), with a plain error message */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[], what: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const run = useCallback(load, deps);
  const reload = useCallback(async () => {
    setLoading(true); setError(null);
    try { setData(await run()); } catch (cause) { setError(errorMessage(cause, what)); } finally { setLoading(false); }
  }, [run, what]);
  useEffect(() => { void reload(); }, [reload]);
  return { data, error, loading, reload };
}

const TONES: Record<string, 'success' | 'warn' | 'danger' | 'brand' | 'neutral'> = {
  active: 'success', paid: 'success', success: 'success', successful: 'success', published: 'success',
  trialing: 'brand', trial: 'brand', pending: 'warn', past_due: 'warn', expiring: 'warn', draft: 'neutral',
  failed: 'danger', suspended: 'danger', cancelled: 'neutral', expired: 'danger', abandoned: 'neutral', retired: 'neutral', inactive: 'neutral',
};

/** A status as a word, coloured only when it means something */
export function StatusPill({ status }: { status: string | null | undefined }) {
  const s = (status ?? '').toLowerCase();
  if (!s) return <Pill>Unknown</Pill>;
  const label = s === 'trialing' ? 'On trial' : s === 'past_due' ? 'Payment late' : s === 'success' || s === 'successful' ? 'Paid' : humaniseToken(s);
  return <Pill tone={TONES[s] ?? 'neutral'}>{label}</Pill>;
}

/** Loading and error rows that keep the page layout */
export function LoadState({ loading, error, onRetry }: { loading: boolean; error: string | null; onRetry: () => void }) {
  if (error) return (
    <div className="rounded-lg border border-danger/30 bg-danger-soft px-4 py-3 text-[13px] text-danger" role="alert">
      {error} <button type="button" className="ml-2 font-medium underline" onClick={onRetry}>Try again</button>
    </div>
  );
  if (loading) return <p className="m-0 py-6 text-center text-[13px] text-ink-3" role="status">Loading…</p>;
  return null;
}
