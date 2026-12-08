// /admin/signups: how far new owners get through sign-up and setup, where they
// stop, and the errors they saw on the way. From the app's own journey reports
// (src/utils/signupJourney.ts); nothing goes to an outside service.
import { useMemo, useState } from 'react';
import { Card, CardHead, Page, PageHeader, Pill, Stat, cn } from '../../components/kit';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { PlatformAdminService, type SignupJourney } from '../../services/platformAdmin.service';
import { formatNumber } from '../../utils/format';
import { LoadState, since, useLoad } from './adminUi';

type Period = '7' | '30' | '90';
type Who = 'all' | 'stuck' | 'errors' | 'finished';

const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);

function duration(minutes: number | null): string {
  if (minutes == null) return 'Not yet';
  if (minutes < 60) return `${Math.max(1, minutes)} min`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h`;
  return `${Math.round(minutes / 1440)} days`;
}

export default function AdminSignups() {
  const [period, setPeriod] = useState<Period>('30');
  const journey = useLoad(() => PlatformAdminService.getSignupJourney(Number(period)), [period], 'load sign-ups');
  const data = journey.data;

  return (
    <Page width="wide">
      <PageHeader
        eyebrow="Sign-ups"
        title="Where new owners get to"
        subtitle="Everyone who started in this period, from visiting the website to reaching their dashboard."
        actions={<SegmentedControl label="Period" value={period} onChange={setPeriod}
          options={[{ value: '7', label: '7 days' }, { value: '30', label: '30 days' }, { value: '90', label: '90 days' }]} />}
      />
      <LoadState loading={journey.loading && !data} error={journey.error} onRetry={journey.reload} />
      {data && <Report data={data} />}
    </Page>
  );
}

function Report({ data }: { data: SignupJourney }) {
  const at = (key: string) => data.stages.find((s) => s.key === key)?.people ?? 0;
  const started = at('signup_page');
  const finished = at('dashboard');

  // the step that loses the most people, from opening sign-up onwards
  const leak = useMemo(() => {
    let worst: { from: string; to: string; lost: number; share: number } | null = null;
    data.stages.forEach((s, i) => {
      if (i < 2) return;
      const before = data.stages[i - 1];
      const lost = before.people - s.people;
      if (lost > 0 && (!worst || lost > worst.lost)) worst = { from: before.label, to: s.label, lost, share: pct(lost, before.people) };
    });
    return worst as { from: string; to: string; lost: number; share: number } | null;
  }, [data]);

  if (data.stages.every((s) => s.people === 0)) {
    return (
      <Card className="text-center">
        <p className="m-0 text-[15px] font-medium text-ink">No sign-ups in the last {data.days} days yet</p>
        <p className="m-0 mt-1 text-[13px] text-ink-2">Steps show here as soon as someone opens the website or the sign-up page.</p>
      </Card>
    );
  }

  return (
    <div className="grid gap-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Opened sign-up" value={formatNumber(started)} hint={`${formatNumber(at('visited'))} visited the website`} />
        <Stat label="Reached dashboard" value={formatNumber(finished)} hint={started ? `${pct(finished, started)}% of those who opened sign-up` : undefined} tone={finished ? 'success' : undefined} />
        <Stat label="Stuck on the way" value={formatNumber(Math.max(0, started - finished))} hint="Opened sign-up, not in yet" tone={started - finished > 0 ? 'warn' : undefined} />
        <Stat label="Typical time to finish" value={duration(data.medianMinutesToDashboard)} hint="From the sign-up form to the dashboard" />
      </div>

      {leak && (
        <div className="rounded-xl border border-warn/30 bg-warn-soft px-4 py-3 text-[13.5px] text-ink">
          <span className="font-semibold">Most people stop after “{leak.from}”.</span>{' '}
          {formatNumber(leak.lost)} ({leak.share}%) didn’t get to “{leak.to}”.
        </div>
      )}

      <Card>
        <CardHead title="The journey" hint="How many people reached each step. Each bar is a share of everyone who visited." />
        <Funnel stages={data.stages} />
      </Card>

      <Card padded={false} className="overflow-hidden">
        <div className="px-5 pt-5"><CardHead title="What went wrong" hint="Errors new owners saw, in the words the screen showed them" /></div>
        {data.errors.length === 0
          ? <p className="m-0 px-5 pb-5 text-[13px] text-ink-3">No errors in this period.</p>
          : (
            <ul className="m-0 list-none divide-y divide-line p-0">
              {data.errors.map((e) => (
                <li key={`${e.stage}|${e.message}`} className="grid gap-1 px-5 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-4">
                  <div className="min-w-0">
                    <p className="m-0 text-[13.5px] text-ink">{e.message}</p>
                    <p className="m-0 mt-0.5 text-[12.5px] text-ink-3">At “{e.stage}” · last {since(e.lastAt, 'never')}</p>
                  </div>
                  <p className="m-0 text-[12.5px] text-ink-2 tabular-nums sm:text-right">
                    <span className="font-semibold text-ink">{formatNumber(e.people)}</span> {e.people === 1 ? 'person' : 'people'} · {formatNumber(e.count)} {e.count === 1 ? 'time' : 'times'}
                  </p>
                </li>
              ))}
            </ul>
          )}
      </Card>

      <People people={data.people} />
    </div>
  );
}

function Funnel({ stages }: { stages: SignupJourney['stages'] }) {
  const top = Math.max(1, ...stages.map((s) => s.people));
  return (
    <ol className="m-0 grid list-none gap-3 p-0">
      {stages.map((s, i) => {
        const before = i > 0 ? stages[i - 1].people : null;
        const lost = before != null ? before - s.people : 0;
        return (
          <li key={s.key} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 sm:grid-cols-[200px_minmax(0,1fr)_120px]">
            <span className="min-w-0 truncate text-[13.5px] text-ink">{s.label}</span>
            <span className="text-right text-[13.5px] font-semibold tabular-nums text-ink sm:order-3">
              {formatNumber(s.people)}
              {before != null && before > 0 && <span className="ml-1.5 font-normal text-ink-3">{pct(s.people, before)}%</span>}
            </span>
            <span className="col-span-2 flex items-center gap-2 sm:col-span-1 sm:order-2">
              <span className="h-2.5 flex-1 overflow-hidden rounded-full bg-tray">
                <span className={cn('block h-full rounded-full', i === stages.length - 1 ? 'bg-success' : 'bg-brand')} style={{ width: `${(s.people / top) * 100}%` }} />
              </span>
              {lost > 0 && <span className="w-[64px] shrink-0 text-right text-[12px] tabular-nums text-danger">−{formatNumber(lost)}</span>}
              {lost <= 0 && <span className="w-[64px] shrink-0" />}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

const WHO: { id: Who; label: string }[] = [
  { id: 'all', label: 'Everyone' },
  { id: 'stuck', label: 'Stuck' },
  { id: 'errors', label: 'Saw an error' },
  { id: 'finished', label: 'Finished' },
];

function People({ people }: { people: SignupJourney['people'] }) {
  const [who, setWho] = useState<Who>('stuck');
  const shown = people.filter((p) => who === 'all' || (who === 'stuck' && !p.finished) || (who === 'errors' && p.errorCount > 0) || (who === 'finished' && p.finished));
  const count = (id: Who) => people.filter((p) => id === 'all' || (id === 'stuck' && !p.finished) || (id === 'errors' && p.errorCount > 0) || (id === 'finished' && p.finished)).length;

  return (
    <Card padded={false} className="overflow-hidden">
      <div className="px-5 pt-5"><CardHead title="People" hint="Newest first. Visitors show by email once they type it on the sign-up form." /></div>
      <div className="-mt-1 flex gap-1.5 overflow-x-auto px-5 pb-3 [scrollbar-width:none]" role="group" aria-label="Show">
        {WHO.map((w) => (
          <button key={w.id} type="button" aria-pressed={who === w.id} onClick={() => setWho(w.id)}
            className={cn('inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-[13px] transition-colors',
              who === w.id ? 'border-ink bg-ink font-medium text-surface' : 'border-line-strong bg-surface text-ink-2 hover:text-ink')}>
            {w.label}<span className={cn('tabular-nums', who === w.id ? 'text-surface/70' : 'text-ink-3')}>{formatNumber(count(w.id))}</span>
          </button>
        ))}
      </div>
      {shown.length === 0
        ? <p className="m-0 border-t border-line px-5 py-6 text-center text-[13px] text-ink-3">Nobody here in this period.</p>
        : (
          <ul className="m-0 list-none divide-y divide-line border-t border-line p-0">
            {shown.map((p, i) => (
              <li key={`${p.email ?? 'visitor'}-${p.firstAt}-${i}`} className="grid gap-1.5 px-5 py-3 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1.2fr)_minmax(0,1fr)] sm:items-center sm:gap-4">
                <div className="min-w-0">
                  <p className="m-0 truncate text-[13.5px] font-medium text-ink">{p.email ?? 'Visitor (no email yet)'}</p>
                  <p className="m-0 text-[12.5px] text-ink-3">{[p.device && p.device[0].toUpperCase() + p.device.slice(1), `started ${since(p.firstAt, 'recently')}`].filter(Boolean).join(' · ')}</p>
                </div>
                <div className="min-w-0">
                  {p.finished
                    ? <Pill tone="success">Reached dashboard</Pill>
                    : <p className="m-0 text-[13px] text-ink-2">Got to <span className="font-medium text-ink">{p.reached}</span><br className="hidden sm:inline" /><span className="sm:hidden"> · </span><span className="text-warn-ink">stopped before {p.stuckAt?.toLowerCase()}</span></p>}
                </div>
                <div className="min-w-0 text-[12.5px] sm:text-right">
                  {p.errorCount > 0
                    ? <p className="m-0 truncate text-danger" title={p.lastError ?? undefined}>{p.errorCount} {p.errorCount === 1 ? 'error' : 'errors'}: {p.lastError}</p>
                    : <p className="m-0 text-ink-3">No errors</p>}
                  <p className="m-0 text-ink-3">Last seen {since(p.lastAt, 'never')}</p>
                </div>
              </li>
            ))}
          </ul>
        )}
    </Card>
  );
}
