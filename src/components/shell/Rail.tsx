// The left icon rail on computers: 48px wide, opens to 208px over the page on
// hover or keyboard focus so the labels show. Groups are split by a hairline.
import type { ComponentType, ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { cn } from '../kit';

export interface RailBadge { count?: number; label: string; tone?: 'brand' | 'warn' | 'success' }
export interface RailItem {
  to: string;
  label: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the shop and platform icon sets have different prop types
  icon: ComponentType<any>;
  end?: boolean;
  badge?: RailBadge;
  tour?: string;
  title?: string;
}

const DOT = { brand: 'bg-brand', warn: 'bg-warn', success: 'bg-success' } as const;

/** Text that only shows while the rail is open */
export const railLabel = 'opacity-0 transition-opacity duration-100 group-hover/rail:opacity-100 group-focus-within/rail:opacity-100';

export function Rail({ groups, footer, label = 'Main navigation' }: { groups: RailItem[][]; footer?: ReactNode; label?: string }) {
  return (
    <nav aria-label={label} className="group/rail sticky top-12 z-30 hidden h-[calc(100dvh-48px)] w-12 shrink-0 lg:block">
      <div className="absolute inset-y-0 left-0 flex w-12 flex-col overflow-hidden border-r border-line bg-canvas transition-[width,box-shadow] duration-150 group-hover/rail:w-52 group-hover/rail:shadow-pop group-focus-within/rail:w-52 group-focus-within/rail:shadow-pop">
        <div className="flex flex-1 flex-col gap-0.5 overflow-y-auto overflow-x-hidden p-2">
          {groups.filter((g) => g.length > 0).map((group, gi) => (
            <div key={gi} className="flex flex-col gap-0.5">
              {gi > 0 && <div className="-mx-2 my-1.5 h-px bg-line" aria-hidden="true" />}
              {group.map((item) => (
                <NavLink key={item.to} to={item.to} end={item.end} data-tour={item.tour}
                  aria-label={item.badge ? `${item.label}, ${item.badge.label}` : item.label}
                  title={item.title ?? item.label}
                  className={({ isActive }) => cn('relative flex h-8 items-center gap-3 whitespace-nowrap rounded-lg px-2 text-[13px] no-underline transition-colors',
                    isActive ? 'bg-tray text-ink' : 'text-ink-3 hover:bg-hover hover:text-ink')}>
                  <item.icon width={16} height={16} className="shrink-0" aria-hidden="true" />
                  <span className={cn('min-w-0 flex-1 truncate', railLabel)}>{item.label}</span>
                  {item.badge && (
                    <>
                      {item.badge.count !== undefined && (
                        <span className={cn('ml-auto rounded-xs border border-line-strong bg-tray px-1 font-mono text-[10px] leading-4 tabular-nums text-ink-2', railLabel)} aria-hidden="true">
                          {item.badge.count > 99 ? '99+' : item.badge.count}
                        </span>
                      )}
                      <span className={cn('absolute left-[22px] top-[7px] size-1.5 rounded-full group-hover/rail:hidden group-focus-within/rail:hidden', DOT[item.badge.tone ?? 'brand'])} aria-hidden="true" />
                    </>
                  )}
                </NavLink>
              ))}
            </div>
          ))}
        </div>
        {footer && <div className="shrink-0 border-t border-line p-2">{footer}</div>}
      </div>
    </nav>
  );
}
