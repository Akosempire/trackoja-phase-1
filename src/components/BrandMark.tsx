// The TrackOja mark: a striped market awning over three rising bars (your shop,
// and how it's doing). Same drawing as public/logo-mark.svg and the app icons.
const STRIPES = [11, 18, 25, 32, 39, 46];

export function BrandMark({ className = 'size-8', title }: { className?: string; title?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={`shrink-0 ${className}`} role={title ? 'img' : undefined} aria-label={title} aria-hidden={title ? undefined : true}>
      <rect width="64" height="64" rx="15" fill="#4a52e0" />
      <rect x="11" y="10" width="42" height="3" rx="1.5" fill="#fff" />
      {STRIPES.map((x, i) => (
        <path key={x} d={`M${x} 12h7V19a3.5 3.5 0 0 1-7 0Z`} fill="#fff" fillOpacity={i % 2 ? 0.55 : 1} />
      ))}
      <rect x="15" y="40" width="9" height="13" rx="2" fill="#fff" />
      <rect x="27.5" y="33" width="9" height="20" rx="2" fill="#fff" />
      <rect x="40" y="26" width="9" height="27" rx="2" fill="#f5a524" />
    </svg>
  );
}
