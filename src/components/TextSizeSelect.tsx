import { useEffect, useState } from 'react';

// Text size for this phone. The app's sizes are in pixels, so this scales the
// whole page (text, buttons and spacing together) with CSS zoom: bigger text
// and bigger targets, still laid out for the screen. Kept per device, like the
// phone's own font setting.
export type TextSize = 'normal' | 'large' | 'larger';
const key = 'trackoja-text-size';
export const TEXT_SIZES: { value: TextSize; label: string; zoom: number }[] = [
  { value: 'normal', label: 'Normal', zoom: 1 },
  { value: 'large', label: 'Large', zoom: 1.12 },
  { value: 'larger', label: 'Larger', zoom: 1.25 },
];

export function readTextSize(): TextSize {
  try {
    const value = localStorage.getItem(key);
    if (value === 'large' || value === 'larger') return value;
  } catch { /* Storage can be unavailable in private browsing. */ }
  return 'normal';
}

export function applyTextSize(size: TextSize) {
  const root = document.documentElement;
  if (size === 'normal') delete root.dataset.textSize;
  else root.dataset.textSize = size;
}

/** Remember and apply a text size; other open controls hear about it */
export function saveTextSize(size: TextSize) {
  applyTextSize(size);
  try { localStorage.setItem(key, size); } catch { /* still applies for this visit */ }
  window.dispatchEvent(new Event('trackoja-text-size-change'));
}

export function TextSizeSelect() {
  const [size, setSize] = useState(readTextSize);
  useEffect(() => {
    const sync = () => setSize(readTextSize());
    window.addEventListener('storage', sync);
    window.addEventListener('trackoja-text-size-change', sync);
    return () => { window.removeEventListener('storage', sync); window.removeEventListener('trackoja-text-size-change', sync); };
  }, []);
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-[15px] font-semibold text-ink" id="text-size-label">Text size</span>
      <div className="inline-flex rounded-lg border border-line-strong p-0.5" role="radiogroup" aria-labelledby="text-size-label">
        {TEXT_SIZES.map((option) => (
          <button key={option.value} type="button" role="radio" aria-checked={size === option.value}
            className={`min-h-10 rounded-md px-3 font-semibold ${size === option.value ? 'bg-brand text-white' : 'text-ink-2 hover:text-ink'}`}
            style={{ fontSize: `${13 * option.zoom}px` }}
            onClick={() => {
              setSize(option.value);
              saveTextSize(option.value);
            }}>
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}
