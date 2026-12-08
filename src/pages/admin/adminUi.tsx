// Small pieces shared by the /admin pages.
import { useCallback, useEffect, useState } from 'react';
import { Pill } from '../../components/kit';
import { LogoLoader } from '../../components/ui/LogoLoader';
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
  if (loading) return <LogoLoader size="sm" className="py-6" />;
  return null;
}

export type AccessKey = 'trial' | 'trial_ended' | 'paying' | 'expired' | 'late' | 'suspended' | 'other';
export interface Access { key: AccessKey; label: string; tone: 'success' | 'warn' | 'danger' | 'brand' | 'neutral'; detail: string | null; daysLeft: number | null }

const dayWord = (n: number) => `${n} day${n === 1 ? '' : 's'}`;

/**
 * Where a business stands, in words: a trial whose date has passed reads
 * "Trial ended", not "On trial". `detail` says when it ends or ended.
 */
export function accessOf(status: string | null | undefined, trialEndsAt: string | null | undefined, expiresAt: string | null | undefined, now = Date.now()): Access {
  const s = (status ?? '').toLowerCase();
  const left = (at: string | null | undefined) => {
    if (!at) return null;
    const t = new Date(at).getTime();
    return Number.isNaN(t) ? null : Math.ceil((t - now) / 86_400_000);
  };
  const when = (d: number | null, ending: string, ended: string) =>
    d == null ? null : d < 0 ? `${ended} ${dayWord(-d)} ago` : d === 0 ? `${ending} today` : d === 1 ? `${ending} tomorrow` : `${ending} in ${dayWord(d)}`;
  if (s === 'suspended') return { key: 'suspended', label: 'Suspended', tone: 'danger', detail: 'Can’t use TrackOja', daysLeft: null };
  if (s === 'past_due') return { key: 'late', label: 'Payment late', tone: 'warn', detail: when(left(expiresAt), 'Ends', 'Ended'), daysLeft: left(expiresAt) };
  if (s === 'trialing' || (s === 'pending' && trialEndsAt)) {
    const d = left(trialEndsAt);
    return d != null && d < 0
      ? { key: 'trial_ended', label: 'Trial ended', tone: 'warn', detail: when(d, 'Ends', 'Ended'), daysLeft: d }
      : { key: 'trial', label: 'On trial', tone: 'brand', detail: when(d, 'Ends', 'Ended'), daysLeft: d };
  }
  if (s === 'active') {
    const d = left(expiresAt);
    return d != null && d < 0
      ? { key: 'expired', label: 'Expired', tone: 'danger', detail: when(d, 'Ends', 'Ended'), daysLeft: d }
      : { key: 'paying', label: 'Paying', tone: 'success', detail: d == null ? null : d <= 14 ? when(d, 'Renews', 'Ended') : `Paid until ${new Date(expiresAt!).toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' })}`, daysLeft: d };
  }
  if (s === 'expired') return { key: 'expired', label: 'Expired', tone: 'danger', detail: when(left(expiresAt), 'Ends', 'Ended'), daysLeft: left(expiresAt) };
  return { key: 'other', label: s ? humaniseToken(s) : 'No plan', tone: 'neutral', detail: null, daysLeft: null };
}

/** The access state as a pill */
export function AccessPill({ access }: { access: Access }) {
  return <Pill tone={access.tone}>{access.label}</Pill>;
}

/** "2h ago", "yesterday", "3 days ago" (lower case, to follow other words), or the fallback when it never happened */
export function since(at: string | null | undefined, never: string, now = Date.now()): string {
  if (!at) return never;
  const t = new Date(at).getTime();
  if (Number.isNaN(t)) return never;
  const mins = Math.max(0, Math.floor((now - t) / 60_000));
  if (mins < 60) return mins < 2 ? 'just now' : `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'yesterday';
  if (days < 30) return `${days} days ago`;
  return new Date(at).toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' });
}
