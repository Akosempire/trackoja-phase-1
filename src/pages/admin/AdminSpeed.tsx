// /admin/speed: how fast the app is for real shops, from the app's own speed
// reports (src/utils/speedReport.ts); nothing goes to an outside service.
// "Typical" is the median; "slow" is what 1 in 10 requests take or more.
import { useState } from 'react';
import { Card, CardHead, Page, PageHeader, Stat, cn } from '../../components/kit';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { PlatformAdminService, type SpeedReport, type SpeedStat } from '../../services/platformAdmin.service';
import { formatNumber } from '../../utils/format';
import { LoadState, useLoad } from './adminUi';

type Period = '1' | '7' | '30';

/** Cloudflare locations people are most likely to see */
const PLACES: Record<string, string> = {
  LOS: 'Lagos', ABV: 'Abuja', ACC: 'Accra', DUR: 'Durban', JNB: 'Johannesburg', CPT: 'Cape Town', NBO: 'Nairobi', MBA: 'Mombasa',
  KGL: 'Kigali', DKR: 'Dakar', CAI: 'Cairo', CMN: 'Casablanca', LAD: 'Luanda', FRA: 'Frankfurt', LHR: 'London', AMS: 'Amsterdam',
  CDG: 'Paris', MRS: 'Marseille', MAD: 'Madrid', LIS: 'Lisbon', IAD: 'Washington', EWR: 'Newark', DXB: 'Dubai',
};
const COUNTRIES: Record<string, string> = {
  NG: 'Nigeria', GH: 'Ghana', ZA: 'South Africa', KE: 'Kenya', GB: 'United Kingdom', US: 'United States', CA: 'Canada', DE: 'Germany',
  FR: 'France', NL: 'Netherlands', IE: 'Ireland', AE: 'United Arab Emirates', CM: 'Cameroon', BJ: 'Benin', TG: 'Togo', SN: 'Senegal',
};
const NETS: Record<string, string> = { '4g': '4G or better', '3g': '3G', '2g': '2G', 'slow-2g': 'Very slow (2G)', Unknown: 'Not reported' };
const DEVICES: Record<string, string> = { phone: 'Phone', tablet: 'Tablet', computer: 'Computer', unknown: 'Not known', Unknown: 'Not known' };

const secs = (ms: number | null) => (ms == null ? '—' : ms < 1000 ? `${(ms / 1000).toFixed(2)} s` : `${(ms / 1000).toFixed(1)} s`);
/** rpc:list_low_stock → "list low stock"; query:products:select → "products (read)" */
function callName(key: string) {
  const [kind, a, b] = key.split(':');
  if (kind === 'rpc') return (a ?? key).replace(/_/g, ' ');
  if (kind === 'query') return `${(a ?? '').replace(/_/g, ' ')} (${b === 'select' ? 'read' : b === 'insert' ? 'add' : b === 'update' ? 'change' : b === 'delete' ? 'remove' : b})`;
  return key;
}

export default function AdminSpeed() {
  const [period, setPeriod] = useState<Period>('7');
  const speed = useLoad(() => PlatformAdminService.getSpeed(Number(period)), [period], 'load the speed report');
  return (
    <Page width="wide">
      <PageHeader
        eyebrow="Speed"
        title="How fast the app is for shops"
        subtitle="Measured on owners' and staff's own phones and computers while they use the app."
        actions={<SegmentedControl label="Period" value={period} onChange={setPeriod}
          options={[{ value: '1', label: 'Today' }, { value: '7', label: '7 days' }, { value: '30', label: '30 days' }]} />}
      />
      <LoadState loading={speed.loading && !speed.data} error={speed.error} onRetry={speed.reload} />
      {speed.data && <Report data={speed.data} />}
    </Page>
  );
}

function Report({ data }: { data: SpeedReport }) {
  if (data.requests.count === 0 && data.opens.count === 0) {
    return (
      <Card className="text-center">
        <p className="m-0 text-[15px] font-medium text-ink">No speed reports yet</p>
        <p className="m-0 mt-1 text-[13px] text-ink-2">They arrive about a minute after someone uses the app.</p>
      </Card>
    );
  }
  const failedShare = data.requests.count ? Math.round((data.failed / data.requests.count) * 100) : 0;
  return (
    <div className="grid gap-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Typical request" value={secs(data.requests.typicalMs)} hint={`1 in 10 take ${secs(data.requests.slowMs)} or more`} />
        <Stat label="Opening the app" value={secs(data.opens.typicalMs)} hint={`1 in 10 take ${secs(data.opens.slowMs)} or more`} />
        <Stat label="Requests measured" value={formatNumber(data.requests.count)} hint={`From ${formatNumber(data.people)} ${data.people === 1 ? 'person' : 'people'}`} />
        <Stat label="Didn't get through" value={`${failedShare}%`} hint={`${formatNumber(data.failed)} requests`} tone={failedShare >= 5 ? 'warn' : undefined} />
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Table title="Where Cloudflare answered" hint="The nearest Cloudflare location their internet reached" rows={data.byColo} label={(k) => PLACES[k] ? `${PLACES[k]} (${k})` : k} />
        <Table title="Country" rows={data.byCountry} label={(k) => COUNTRIES[k] ?? k} />
        <Table title="Network" hint="As the phone or browser reports it" rows={data.byNet} label={(k) => NETS[k] ?? k} />
        <Table title="Device" rows={data.byDevice} label={(k) => DEVICES[k] ?? k} />
      </div>

      <Table title="Slowest calls" hint="Seen at least 5 times, slowest typical time first" rows={data.slowest} label={callName} />
      {data.byDay.length > 1 && <Table title="By day" rows={data.byDay} label={(k) => new Date(`${k}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })} />}
    </div>
  );
}

function Table({ title, hint, rows, label }: { title: string; hint?: string; rows: SpeedStat[]; label: (key: string) => string }) {
  const top = Math.max(1, ...rows.map((r) => r.slowMs ?? 0));
  return (
    <Card padded={false} className="overflow-hidden">
      <div className="px-5 pt-5"><CardHead title={title} hint={hint} /></div>
      {rows.length === 0 ? <p className="m-0 px-5 pb-5 text-[13px] text-ink-3">Nothing yet.</p> : (
        <ul className="m-0 list-none divide-y divide-line border-t border-line p-0">
          <li className="hidden grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_72px_72px_72px] gap-3 px-5 py-2 text-[11.5px] font-medium uppercase tracking-wide text-ink-3 sm:grid">
            <span>Name</span><span /><span className="text-right">Typical</span><span className="text-right">Slow</span><span className="text-right">Count</span>
          </li>
          {rows.map((r) => (
            <li key={r.key} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 px-5 py-2.5 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_72px_72px_72px] sm:items-center">
              <span className="min-w-0 truncate text-[13.5px] text-ink">{label(r.key)}</span>
              <span className="col-span-2 order-last flex h-2 overflow-hidden rounded-full bg-tray sm:order-none sm:col-span-1" aria-hidden="true">
                <span className={cn('block h-full rounded-full', (r.typicalMs ?? 0) > 1500 ? 'bg-warn' : 'bg-brand')} style={{ width: `${((r.typicalMs ?? 0) / top) * 100}%` }} />
              </span>
              <span className="text-right text-[13px] tabular-nums text-ink sm:block">
                <span className="font-semibold">{secs(r.typicalMs)}</span>
                <span className="text-ink-3 sm:hidden"> · slow {secs(r.slowMs)} · {formatNumber(r.count)}</span>
              </span>
              <span className="hidden text-right text-[13px] tabular-nums text-ink-2 sm:block">{secs(r.slowMs)}</span>
              <span className="hidden text-right text-[13px] tabular-nums text-ink-3 sm:block">{formatNumber(r.count)}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
