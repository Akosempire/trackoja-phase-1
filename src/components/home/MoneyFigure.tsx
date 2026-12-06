// Money in a light display style with small kobo: ₦158,100 or ₦3,227·50
import { cn } from '../kit';

export function MoneyFigure({ value, className, size = 'lg' }: { value: number; className?: string; size?: 'lg' | 'md' }) {
  const whole = Math.trunc(value);
  const kobo = Math.round(Math.abs(value - whole) * 100);
  return (
    <span className={cn('font-normal tracking-tight tabular-nums text-ink', size === 'lg' ? 'text-[34px] leading-none sm:text-[40px]' : 'text-[26px] leading-none', className)}>
      ₦{whole.toLocaleString('en-NG')}
      {kobo > 0 && <sup className="ml-0.5 align-super text-[0.42em] font-normal text-ink-2">.{String(kobo).padStart(2, '0')}</sup>}
    </span>
  );
}
