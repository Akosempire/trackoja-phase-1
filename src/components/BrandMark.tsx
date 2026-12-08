// The TrackOja mark: a striped market awning over three rising bars (your shop,
// and how it's doing). Drawn without a tile: indigo on light screens, white on
// dark ones; the tall bar is always amber. The app icons in public/ keep their
// tile, since a home-screen icon needs one.
const STRIPES = [11, 18, 25, 32, 39, 46];

/**
 * `moving`: the loading effect (bars rise in turn, the awning shimmers).
 * `pulse`: the same effect once every few seconds, for the landing page logo.
 * Both stay still when motion is turned off.
 */
export function BrandMark({ className = 'size-8', title, tone = 'brand', moving = false, pulse = false }: { className?: string; title?: string; tone?: 'brand' | 'light'; moving?: boolean; pulse?: boolean }) {
  const animated = moving || pulse;
  const ink = tone === 'light' ? '#fff' : '#4a52e0';
  return (
    <svg viewBox="8 7 48 49" className={`shrink-0 ${moving ? 'brand-moving ' : pulse ? 'brand-pulse ' : ''}${className}`} role={title ? 'img' : undefined} aria-label={title} aria-hidden={title ? undefined : true}>
      <rect x="11" y="10" width="42" height="3" rx="1.5" fill={ink} />
      {STRIPES.map((x, i) => (
        <path key={x} className="brand-stripe" style={animated ? { animationDelay: `${i * 90}ms` } : undefined} d={`M${x} 12h7V19a3.5 3.5 0 0 1-7 0Z`} fill={ink} fillOpacity={i % 2 ? 0.45 : 1} />
      ))}
      <rect className="brand-bar" x="15" y="40" width="9" height="13" rx="2" fill={ink} />
      <rect className="brand-bar" style={animated ? { animationDelay: '160ms' } : undefined} x="27.5" y="33" width="9" height="20" rx="2" fill={ink} />
      <rect className="brand-bar" style={animated ? { animationDelay: '320ms' } : undefined} x="40" y="26" width="9" height="27" rx="2" fill="#f5a524" />
    </svg>
  );
}
