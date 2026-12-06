import { useEffect, useState } from 'react';

export type ThemePreference = 'light' | 'dark' | 'system';
const key = 'trackoja-theme';

export function readTheme(): ThemePreference {
  try {
    const value = localStorage.getItem(key);
    if (value === 'light' || value === 'dark' || value === 'system') return value;
  } catch { /* Storage can be unavailable in private browsing. */ }
  // The Waya dashboard is a light system by default. Falling back to the OS
  // preference silently rendered the whole dashboard dark for anyone on a dark OS.
  return 'light';
}

export function applyTheme(preference: ThemePreference) {
  const dark = preference === 'dark' || (preference === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => meta.setAttribute('content', dark ? '#111215' : '#fbfbfc'));
}

/** Remember and apply a choice; other open controls hear about it */
export function saveTheme(value: ThemePreference) {
  applyTheme(value);
  try {
    localStorage.setItem(key, value);
    window.dispatchEvent(new Event('trackoja-theme-change'));
  } catch { /* The selection still works for this visit. */ }
}

export function ThemeSelect() {
  const [preference, setPreference] = useState(readTheme);
  useEffect(() => {
    applyTheme(preference);
    const media = matchMedia('(prefers-color-scheme: dark)');
    const update = () => applyTheme(preference);
    media.addEventListener('change', update);
    const sync = () => setPreference(readTheme());
    window.addEventListener('storage', sync);
    window.addEventListener('trackoja-theme-change', sync);
    return () => {
      media.removeEventListener('change', update);
      window.removeEventListener('storage', sync);
      window.removeEventListener('trackoja-theme-change', sync);
    };
  }, [preference]);
  return (
    <div className="tl-theme flex flex-wrap items-center justify-between gap-2">
      <span className="text-sm font-medium text-ink" id="appearance-label">Appearance</span>
      <div className="inline-flex gap-0.5 rounded-md bg-tray p-0.5" role="radiogroup" aria-labelledby="appearance-label">
        {([['light', 'Light'], ['dark', 'Dark'], ['system', 'Auto']] as const).map(([value, label]) => (
          <button key={value} type="button" role="radio" aria-checked={preference === value}
            className={`min-h-[30px] rounded-[5px] px-3 text-[13px] font-medium max-sm:min-h-10 ${preference === value ? '' : 'text-ink-2 hover:text-ink'}`}
            onClick={() => {
              setPreference(value);
              applyTheme(value);
              try {
                localStorage.setItem(key, value);
                window.dispatchEvent(new Event('trackoja-theme-change'));
              } catch { /* The selection still works for this visit. */ }
            }}>
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}
