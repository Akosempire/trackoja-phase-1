import { tableBleed } from '../../../components/platform/ui';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { btn } from '../../../components/kit';
import { PlatformService } from '../../../services/platform.service';
import { usePlatform } from '../../../components/platform/PlatformContext';
import {
  PermissionDenied,
  PlatformPageHead,
  RefreshButton,
} from '../../../components/platform/PlatformPageHead';
import { DataTable, type DataTableColumn } from '../../../components/ui/DataTable';
import { SectionHead } from '../../../components/ui/SectionHead';
import { StateBlock } from '../../../components/ui/StateBlock';
import { StatusBadge } from '../../../components/ui/StatusBadge';
import { PLATFORM_AREAS } from '../../../config/platformAreas';
import { formatDateTime, formatNumber, formatRelative, humaniseToken } from '../../../utils/format';
import type { PlatformRecentError, PlatformSystemHealth } from '../../../types';

const AREA = PLATFORM_AREAS.find((area) => area.id === 'health')!;

/**
 * `list_platform_recent_errors` takes a limit and nothing else — no date range
 * — so this reads the most recent 100 failed or attempted rows whatever their
 * age. The grouping below therefore counts occurrences *within those 100 rows*.
 */
const RECENT_ERROR_LIMIT = 100;

/**
 * The status vocabulary this page is allowed to use. There is no `healthy`: a
 * console that can only say 'healthy' or 'failing' will say 'healthy' about
 * everything it does not measure.
 */
type SignalStatus = 'ok' | 'degraded' | 'failing' | 'not_instrumented' | 'unknown';

interface SignalRow {
  key: string;
  name: string;
  /** What the signal would tell an operator, in one sentence. */
  meaning: string;
  status: SignalStatus;
  reading: ReactNode;
  checked: ReactNode;
  diagnostics: ReactNode;
}

/**
 * Reads the two health sources that exist, keeping whichever answered.
 *
 * `get_platform_system_health` and `list_platform_recent_errors` are separate
 * functions with separate failure modes, so one failing must not blank the
 * screen and must not be hidden either: the failures are returned and the page
 * says the figures are partial.
 */
function useHealthData(enabled: boolean) {
  const [health, setHealth] = useState<PlatformSystemHealth | null>(null);
  const [recentErrors, setRecentErrors] = useState<PlatformRecentError[]>([]);
  const [failed, setFailed] = useState<string[]>([]);
  const [loadedAt, setLoadedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!enabled) return;
    setLoading(true);

    const sources: Array<[string, Promise<unknown>]> = [
      ['counters', PlatformService.getSystemHealth()],
      ['recent failures', PlatformService.getRecentErrors(RECENT_ERROR_LIMIT)],
    ];

    const results = await Promise.allSettled(sources.map(([, promise]) => promise));
    const failures: string[] = [];

    results.forEach((result, index) => {
      const [label] = sources[index];
      if (result.status === 'fulfilled') {
        if (index === 0) setHealth(result.value as PlatformSystemHealth);
        else setRecentErrors(result.value as PlatformRecentError[]);
      } else {
        failures.push(label);
      }
    });

    // The server returns no timestamp with either read, so "last checked" is the
    // moment the browser received the answer and is labelled as such.
    setLoadedAt(new Date().toISOString());
    setFailed(failures);
    setLoading(false);
  }, [enabled]);

  useEffect(() => {
    void load();
  }, [load]);

  return { health, recentErrors, failed, loadedAt, loading, reload: load };
}

/**
 * Grade for a real counter.
 *
 * `degraded` means "above zero — there is something here to look at". It is not
 * a threshold: no alerting rule exists to compare against, so any number chosen
 * as a limit would be an invented grade presented as a measurement.
 */
function counterStatus(value: number | null): SignalStatus {
  if (value === null) return 'unknown';
  return value === 0 ? 'ok' : 'degraded';
}

interface FailureGroup {
  action: string;
  occurrences: number;
  failed: number;
  attempted: number;
  latestAt: string;
  businesses: string[];
}

export default function HealthArea() {
  const { can } = usePlatform();
  // `platform:view_health` is the key this area is meant to use; `platform:view`
  // is accepted as the fallback so an operator holding only the older key still
  // reaches the page instead of a blank one.
  const allowed = can('platform:view_health') || can('platform:view');

  const { health, recentErrors, failed, loadedAt, loading, reload } = useHealthData(allowed);
  const partial = failed.length > 0;

  const signals = useMemo<SignalRow[]>(() => {
    const readAt = loadedAt ? formatRelative(loadedAt) : '—';

    const counterRow = (
      key: string,
      name: string,
      meaning: string,
      value: number | null,
      unit: string,
      diagnostics: ReactNode,
    ): SignalRow => ({
      key,
      name,
      meaning,
      status: loading ? 'unknown' : counterStatus(value),
      reading:
        value === null ? (
          <span className="m-0 block text-xs text-ink-3 break-words">No value</span>
        ) : (
          <>
            {formatNumber(value)}
            <p className="m-0 text-xs text-ink-3 break-words">{unit}</p>
          </>
        ),
      checked: loading ? '—' : readAt,
      diagnostics,
    });

    const auditLink = (
      <Link className={btn('outline', 'sm')} to="/platform/audit?status=failed">
        Failed events
      </Link>
    );

    const real: SignalRow[] = [
      counterRow(
        'failed_audit_events',
        'Failed audit events',
        'Audit rows the server recorded as failed in the last 24 hours.',
        health?.failedAuditEvents24h ?? null,
        'in the last 24 hours',
        auditLink,
      ),
      counterRow(
        'failed_transactions',
        'Failed subscription payments',
        'Subscription transactions recorded as failed in the last 24 hours.',
        health?.failedTransactions24h ?? null,
        'in the last 24 hours',
        <Link className={btn('outline', 'sm')} to="/platform/billing?filter=failed">
          Failed payments
        </Link>,
      ),
      counterRow(
        'past_due',
        'Businesses past due',
        'Billing status past_due right now — a business state, not a fault.',
        health?.pastDueOrganizations ?? null,
        'as of this read',
        <Link className={btn('outline', 'sm')} to="/platform/billing?filter=past_due">
          Open billing
        </Link>,
      ),
      counterRow(
        'suspended',
        'Businesses suspended',
        'Billing status suspended right now — access withdrawn, not an outage.',
        health?.suspendedOrganizations ?? null,
        'as of this read',
        <Link className={btn('outline', 'sm')} to="/platform/businesses?billing=suspended">
          Open directory
        </Link>,
      ),
    ];

    return real;
  }, [health, loading, loadedAt]);

  const signalColumns = useMemo<DataTableColumn<SignalRow>[]>(
    () => [
      {
        key: 'signal',
        header: 'Signal',
        label: '',
        sortValue: (row) => row.name.toLowerCase(),
        render: (row) => (
          <div>
            <span className="font-medium text-ink break-words">{row.name}</span>
            <p className="m-0 text-xs text-ink-3 break-words">{row.meaning}</p>
          </div>
        ),
      },
      {
        key: 'reading',
        header: 'Current',
        numeric: true,
        render: (row) => row.reading,
      },
      {
        key: 'status',
        header: 'Status',
        sortValue: (row) => row.status,
        render: (row) => <StatusBadge status={row.status} />,
      },
      {
        key: 'checked',
        header: 'Last checked',
        render: (row) => row.checked,
      },
      {
        key: 'diagnostics',
        header: 'Diagnostics',
        render: (row) => row.diagnostics,
      },
    ],
    [],
  );

  /**
   * Repeated failures collapsed by action. The rows are real, so the counts are
   * real; grouping is presentation, not interpretation.
   */
  const failureGroups = useMemo<FailureGroup[]>(() => {
    const byAction = new Map<string, FailureGroup>();
    for (const entry of recentErrors) {
      const group = byAction.get(entry.action) ?? {
        action: entry.action,
        occurrences: 0,
        failed: 0,
        attempted: 0,
        latestAt: entry.createdAt,
        businesses: [],
      };
      group.occurrences += 1;
      if (entry.status === 'failed') group.failed += 1;
      else group.attempted += 1;
      if (new Date(entry.createdAt).getTime() > new Date(group.latestAt).getTime()) {
        group.latestAt = entry.createdAt;
      }
      // A platform-scoped audit row carries no organisation, so it is named
      // rather than dropped: "Platform-wide" is what the row actually says.
      const business = entry.orgName ?? 'Platform-wide';
      if (!group.businesses.includes(business)) group.businesses.push(business);
      byAction.set(entry.action, group);
    }
    return [...byAction.values()].sort(
      (a, b) => b.occurrences - a.occurrences || a.action.localeCompare(b.action),
    );
  }, [recentErrors]);

  const failureColumns = useMemo<DataTableColumn<FailureGroup>[]>(
    () => [
      {
        key: 'action',
        header: 'Action',
        label: '',
        sortValue: (row) => row.action,
        render: (row) => (
          <div>
            <span className="font-medium text-ink break-words">{humaniseToken(row.action)}</span>
            <p className="m-0 text-xs text-ink-3 break-words">
              <span className="font-mono text-[0.92em]">{row.action}</span>
            </p>
          </div>
        ),
      },
      {
        key: 'occurrences',
        header: 'Occurrences',
        numeric: true,
        sortValue: (row) => row.occurrences,
        render: (row) => formatNumber(row.occurrences),
      },
      {
        key: 'split',
        header: 'Failed / attempted',
        numeric: true,
        render: (row) => `${formatNumber(row.failed)} / ${formatNumber(row.attempted)}`,
      },
      {
        key: 'latest',
        header: 'Most recent',
        sortValue: (row) => row.latestAt,
        render: (row) => (
          <div>
            <span className="font-medium text-ink whitespace-nowrap">{formatDateTime(row.latestAt)}</span>
            <p className="m-0 text-xs text-ink-3 whitespace-nowrap">{formatRelative(row.latestAt)}</p>
          </div>
        ),
      },
      {
        key: 'businesses',
        header: 'Businesses',
        render: (row) =>
          row.businesses.length <= 3
            ? row.businesses.join(', ')
            : `${row.businesses.slice(0, 3).join(', ')} and ${row.businesses.length - 3} more`,
      },
    ],
    [],
  );

  if (!allowed) {
    return (
      <>
        <PlatformPageHead area={AREA} />
        <PermissionDenied what="system health" permission="platform:view_health" />
      </>
    );
  }

  return (
    <>
      <PlatformPageHead
        area={AREA}
        description="Failed payments and events, and businesses that need a look."
        actions={<RefreshButton onClick={() => void reload()} loading={loading} />}
      />

      {partial && (
        <div className="flex min-w-0 flex-col gap-0.5 rounded-lg border px-4 py-3 text-[13px] break-words border-warn/30 bg-warn-soft" role="status">
          <div>
            <p className="m-0 text-sm font-semibold text-ink">Some readings could not be loaded</p>
            <p className="m-0 text-[13px] text-ink-2">
              Some figures below may be missing. Refresh to try again.
            </p>
          </div>
        </div>
      )}

      {/* ── Signals ───────────────────────────────────────────────── */}
      <section className="min-w-0 rounded-xl border border-line bg-surface p-5 shadow-card [&>*+*]:mt-4 [&>.section-head+*]:mt-0" aria-labelledby="health-signals">
        <SectionHead
          id="health-signals"
          title="Signals"
          sub="Read each time you open or refresh this page."
        />
        <div className={tableBleed}>
          <DataTable
            columns={signalColumns}
            rows={signals}
            rowKey={(row) => row.key}
            stacked
            loading={loading}
            skeletonRows={6}
            caption="Platform health signals"
          />
        </div>

      </section>

      {/* ── Recent failures, grouped ──────────────────────────────── */}
      <section className="min-w-0 rounded-xl border border-line bg-surface p-5 shadow-card [&>*+*]:mt-4 [&>.section-head+*]:mt-0" aria-labelledby="health-failures">
        <SectionHead
          id="health-failures"
          title="Recent failed events, grouped"
          sub="The latest failed or attempted actions, grouped."
          actions={
            <Link className={btn('ghost', 'sm')} to="/platform/audit?status=failed">
              Open audit logs
            </Link>
          }
        />

        {failed.includes('recent failures') ? (
          <StateBlock
            variant="error"
            title="Could not load recent failures"
            body="list_platform_recent_errors did not return. The counters above are unaffected."
            actions={
              <button type="button" className={btn('outline', 'sm')} onClick={() => void reload()}>
                Try again
              </button>
            }
          />
        ) : (
          <>
            <div className={tableBleed}>
              <DataTable
                columns={failureColumns}
                rows={failureGroups}
                rowKey={(row) => row.action}
                stacked
                loading={loading}
                caption="Recent failed audit events grouped by action"
                empty={
                  <StateBlock
                    variant="empty"
                    title="No failed or attempted audit rows"
                    body="Nothing has failed recently."
                  />
                }
              />
            </div>
          </>
        )}
      </section>

    </>
  );
}
