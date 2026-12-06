// A calm area chart with a hover/touch line and a small label, like a banking
// dashboard. One series in brand blue; an optional comparison as a dashed grey line.
import { useId, useMemo, useRef, useState } from 'react';
import { smoothPath, type Pt } from './chart-path';

interface Props {
  values: number[];
  compare?: number[] | null;
  /** labels for each point, shown in the hover label */
  labels: string[];
  /** small labels under the chart: first, middle and last by default */
  axis?: string[];
  format: (n: number) => string;
  compareLabel?: string;
  height?: number;
  /** points after this index are in the future: not drawn for `values` */
  lastIndex?: number;
  ariaLabel: string;
}

const W = 600;

export function AreaChart({ values, compare, labels, axis, format, compareLabel = 'Yesterday', height = 200, lastIndex, ariaLabel }: Props) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const n = values.length;
  const upto = Math.min(n - 1, lastIndex ?? n - 1);
  const max = Math.max(1, ...values.slice(0, upto + 1), ...(compare ?? []));
  const pad = 8;
  const H = height;
  const x = (i: number) => (n <= 1 ? W / 2 : (i / (n - 1)) * W);
  const y = (v: number) => H - pad - (v / max) * (H - pad * 2);
  const pts: Pt[] = useMemo(() => values.slice(0, upto + 1).map((v, i) => ({ x: x(i), y: y(v) })), [values, upto, max, H]);
  const cmp: Pt[] = useMemo(() => (compare ?? []).map((v, i) => ({ x: x(i), y: y(v) })), [compare, max, H]);
  const line = smoothPath(pts);
  const area = pts.length > 1 ? `${line} L${pts[pts.length - 1].x.toFixed(1)},${H} L${pts[0].x.toFixed(1)},${H} Z` : '';

  const pick = (clientX: number) => {
    const r = box.current?.getBoundingClientRect();
    if (!r || n === 0) return;
    const i = Math.round(((clientX - r.left) / r.width) * (n - 1));
    setHover(Math.max(0, Math.min(n - 1, i)));
  };
  const h = hover;
  const leftPct = h === null ? 0 : (x(h) / W) * 100;

  return (
    <div className="min-w-0">
      <div ref={box} className="relative touch-pan-y select-none" style={{ height: H }}
        onMouseMove={(e) => pick(e.clientX)} onMouseLeave={() => setHover(null)}
        onTouchStart={(e) => pick(e.touches[0].clientX)} onTouchMove={(e) => pick(e.touches[0].clientX)}
        role="img" aria-label={ariaLabel}>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" width="100%" height={H} className="block overflow-visible" aria-hidden="true">
          <defs>
            <linearGradient id={`${id}-fill`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--color-accent)" stopOpacity="0.16" />
              <stop offset="100%" stopColor="var(--color-accent)" stopOpacity="0" />
            </linearGradient>
          </defs>
          {[0.25, 0.5, 0.75].map((f) => <line key={f} x1="0" x2={W} y1={H * f} y2={H * f} stroke="var(--color-border)" strokeDasharray="3 4" vectorEffect="non-scaling-stroke" />)}
          <line x1="0" x2={W} y1={H - 0.5} y2={H - 0.5} stroke="var(--color-border)" vectorEffect="non-scaling-stroke" />
          {cmp.length > 1 && <path d={smoothPath(cmp)} fill="none" stroke="var(--color-text-muted)" strokeWidth="1.5" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />}
          {area && <path d={area} fill={`url(#${id}-fill)`} />}
          {pts.length > 1 && <path d={line} fill="none" stroke="var(--color-accent)" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinecap="round" />}
        </svg>
        {h !== null && (
          <>
            <span className="pointer-events-none absolute top-0 bottom-0 w-px bg-line-strong" style={{ left: `${leftPct}%` }} aria-hidden="true" />
            {h <= upto && <span className="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-surface bg-brand shadow-card" style={{ left: `${leftPct}%`, top: y(values[h]) }} aria-hidden="true" />}
            <div className="pointer-events-none absolute top-2 z-10 whitespace-nowrap rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[12px] shadow-card"
              style={{ left: `${leftPct}%`, transform: `translateX(${leftPct > 70 ? '-105%' : '8px'})` }}>
              <p className="m-0 text-ink-3">{labels[h]}</p>
              <p className="m-0 font-semibold tabular-nums text-ink">{h <= upto ? format(values[h]) : 'Not yet'}</p>
              {compare && <p className="m-0 tabular-nums text-ink-3">{compareLabel} {format(compare[h] ?? 0)}</p>}
            </div>
          </>
        )}
      </div>
      <div className="mt-2 flex justify-between text-[11px] text-ink-3" aria-hidden="true">
        {(axis ?? [labels[0], labels[Math.floor((n - 1) / 2)], labels[n - 1]]).map((l, i) => <span key={i}>{l}</span>)}
      </div>
    </div>
  );
}
