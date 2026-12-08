import { cn } from '../kit';

/**
 * An on/off switch, the same one Settings uses. Name it with `label` (read by
 * screen readers) or point `labelledBy` at the visible title next to it.
 */
export function Switch({ checked, onChange, label, labelledBy, describedBy, disabled }: {
  checked: boolean; onChange: (next: boolean) => void; label?: string; labelledBy?: string; describedBy?: string; disabled?: boolean;
}) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} aria-labelledby={labelledBy} aria-describedby={describedBy}
      disabled={disabled} onClick={() => onChange(!checked)}
      className={cn('relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:opacity-50',
        checked ? 'bg-brand' : 'bg-line-strong')}>
      <span className={cn('inline-block size-5 rounded-full bg-white shadow transition-transform', checked ? 'translate-x-6' : 'translate-x-1')} />
    </button>
  );
}

/**
 * A titled option with a switch on the right: the title and its explanation on
 * the left, the switch lined up with the title. Used for on/off choices inside
 * a card (Also sell by the pack, Track stock).
 */
export function SwitchRow({ id, title, hint, checked, onChange, disabled }: {
  id: string; title: string; hint?: string; checked: boolean; onChange: (next: boolean) => void; disabled?: boolean;
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <h2 className="m-0 text-[14px] font-medium leading-7 text-ink" id={id}>{title}</h2>
        {hint && <p className="m-0 text-[13px] text-ink-3" id={`${id}-hint`}>{hint}</p>}
      </div>
      <Switch checked={checked} onChange={onChange} labelledBy={id} describedBy={hint ? `${id}-hint` : undefined} disabled={disabled} />
    </div>
  );
}
