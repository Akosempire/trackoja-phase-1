import type { KeyboardEvent, ReactNode } from 'react';
import { cn, inputClass } from '../kit';
import { SearchIcon } from '../icons';

/**
 * The row above a list: search on the left (it takes the spare width), then the
 * filters (tabs, a category picker) on the right. On phones the search sits on top
 * and the filters go under it, full width. Every control in it is the same height.
 */
export function FilterBar({ search, children, className }: { search?: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <div className={cn('mb-4 flex flex-col gap-2 sm:flex-row sm:items-center', className)}>
      {search && <div className="flex min-w-0 flex-1 gap-2">{search}</div>}
      {children && <div className="flex min-w-0 shrink-0 flex-col gap-2 sm:flex-row sm:items-center">{children}</div>}
    </div>
  );
}

/** A search box with the magnifier inside it. */
export function SearchField({ value, onChange, label, placeholder, onKeyDown, id }: {
  value: string; onChange: (value: string) => void; label: string; placeholder: string;
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void; id?: string;
}) {
  return (
    <div className="relative min-w-0 flex-1">
      <SearchIcon width={17} height={17} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3" />
      <input id={id} type="search" className={cn(inputClass, 'm-0 max-w-none pl-9')} aria-label={label} placeholder={placeholder}
        value={value} onChange={(event) => onChange(event.target.value)} onKeyDown={onKeyDown} />
    </div>
  );
}
