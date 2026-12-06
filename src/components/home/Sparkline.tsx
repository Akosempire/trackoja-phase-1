// A tiny line of how a figure built up through the day; yesterday dashed behind it.
interface Props { today: number[]; yesterday?: number[]; height?: number; className?: string }

export function Sparkline({ today, yesterday, height = 36, className }: Props) {
  const w = 120;
  const n = Math.max(today.length, yesterday?.length ?? 0);
  if (n < 2) return null;
  const max = Math.max(1, ...today, ...(yesterday ?? []));
  const pad = 2;
  const pts = (vals: number[]) => vals.map((v, i) => `${((i / (n - 1)) * (w - pad * 2) + pad).toFixed(1)},${(height - pad - (v / max) * (height - pad * 2)).toFixed(1)}`).join(' ');
  return (
    <svg viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" className={className} width="100%" height={height} aria-hidden="true" focusable="false">
      {yesterday && yesterday.length > 1 && <polyline points={pts(yesterday)} fill="none" stroke="var(--color-text-muted, #98a2b3)" strokeWidth="1.5" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />}
      <polyline points={pts(today)} fill="none" stroke="var(--color-brand, #1570ef)" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}
