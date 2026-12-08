// Loading, in TrackOja's own words: the logo with its bars rising in turn.
import { BrandMark } from '../BrandMark';

/** A centred logo loader. `label` is read out to screen readers (and shown when `showLabel`). */
export function LogoLoader({ label = 'Loading', showLabel = false, size = 'md', className = '' }: { label?: string; showLabel?: boolean; size?: 'sm' | 'md' | 'lg'; className?: string }) {
  const mark = size === 'sm' ? 'size-7' : size === 'lg' ? 'size-14' : 'size-10';
  return (
    <div className={`flex flex-col items-center justify-center gap-3 text-center ${className}`} role="status" aria-live="polite" aria-busy="true">
      <BrandMark moving className={mark} />
      {showLabel ? <p className="m-0 text-[13px] text-ink-3">{label}…</p> : <span className="sr-only">{label}…</span>}
    </div>
  );
}
