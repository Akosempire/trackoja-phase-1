import { useMemo, useState } from 'react';
import { BUSINESS_CATEGORIES, type BusinessCategory } from '../config/businessModules';
import { BusinessCategoryIllustration } from './BusinessCategoryIllustration';
import { SearchIcon } from './icons';
import { cn, inputClass } from './kit';

interface BusinessCategoryPickerProps {
  value: BusinessCategory | '';
  onChange: (category: BusinessCategory) => void;
}

/** Other words people use for each kind of shop, so the search finds it */
const ALSO_CALLED: Record<BusinessCategory, string> = {
  restaurant: 'food canteen buka cafe café eatery bar lounge kitchen catering bakery fast food drinks suya shawarma chops snacks',
  tailor: 'tailoring sewing fashion designer seamstress alteration aso ebi bespoke',
  fashion_store: 'clothes clothing boutique shoes bags wears thrift okrika jewellery jewelry accessories wigs',
  fabric_textile: 'fabric textile ankara lace material cloth yards aso oke adire',
  supermarket: 'supermarket provisions grocery groceries mini mart minimart store foodstuff',
  pharmacy: 'pharmacy chemist drugs medicine patent medicine drugstore health',
  electronics_gadget: 'phones phone gadgets electronics laptops computers accessories repairs chargers tv',
  beauty_cosmetics: 'beauty cosmetics makeup skincare salon spa hair perfume nails barber',
  building_materials: 'building materials cement blocks iron rods tiles paint plumbing electrical hardware roofing',
  stationery: 'stationery books bookshop office supplies school printing pens paper',
  general_retail: 'retail shop store kiosk general provisions mixed',
  other: 'other services anything',
};

/** Shared by signup and onboarding. Shows every kind first; typing narrows it down. */
export function BusinessCategoryPicker({ value, onChange }: BusinessCategoryPickerProps) {
  const [typed, setTyped] = useState('');
  const query = typed.trim().toLowerCase();
  const shown = useMemo(() => {
    if (!query) return BUSINESS_CATEGORIES;
    const words = query.split(/\s+/);
    return BUSINESS_CATEGORIES.filter((c) => {
      const text = `${c.label} ${c.description} ${ALSO_CALLED[c.value]}`.toLowerCase();
      return words.every((w) => text.includes(w));
    });
  }, [query]);
  const other = BUSINESS_CATEGORIES.find((c) => c.value === 'other');

  return (
    <div>
      <div className="relative mx-auto mb-4 max-w-[420px]">
        <SearchIcon width={16} height={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3" />
        <input type="search" className={cn(inputClass, 'pl-9')} placeholder="Search, like pharmacy or boutique" aria-label="Search kinds of business"
          value={typed} onChange={(e) => setTyped(e.target.value)} />
      </div>

      {shown.length > 0 ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4" role="group" aria-label="Business category">
          {shown.map((category) => (
            <CategoryCard key={category.value} label={category.label} value={category.value} selected={value === category.value} onPick={onChange} />
          ))}
        </div>
      ) : (
        <div className="rounded-xl border border-dashed border-line-strong px-4 py-6 text-center">
          <p className="m-0 text-[14px] text-ink">Nothing matches “{typed.trim()}”.</p>
          <p className="m-0 mt-1 text-[13px] text-ink-2">Choose Other business. You get every core tool, and you can change the kind of business in Settings later.</p>
          {other && (
            <div className="mx-auto mt-4 grid max-w-[200px]">
              <CategoryCard label={other.label} value={other.value} selected={value === other.value} onPick={onChange} />
            </div>
          )}
          <button type="button" className="mt-3 text-[13px] font-medium text-brand-ink underline-offset-2 hover:underline" onClick={() => setTyped('')}>Show all kinds</button>
        </div>
      )}
    </div>
  );
}

function CategoryCard({ label, value, selected, onPick }: { label: string; value: BusinessCategory; selected: boolean; onPick: (c: BusinessCategory) => void }) {
  return (
    <button
      type="button"
      className={cn('relative flex min-h-[140px] min-w-0 flex-col items-center justify-center gap-3 rounded-xl border bg-surface px-3 py-4 text-center transition-colors',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
        selected ? 'border-brand bg-brand-soft ring-2 ring-brand/20' : 'border-line shadow-card hover:border-line-strong hover:bg-subtle')}
      aria-pressed={selected}
      onClick={() => onPick(value)}
    >
      {selected && (
        <span aria-hidden="true" className="absolute right-2.5 top-2.5 inline-flex size-5 items-center justify-center rounded-full bg-brand text-white">
          <svg viewBox="0 0 16 16" className="size-3" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M3.5 8.5l3 3 6-7" /></svg>
        </span>
      )}
      <BusinessCategoryIllustration category={value} />
      <span className={cn('text-[13px] font-semibold leading-[18px]', selected ? 'text-brand-ink' : 'text-ink')}>{label}</span>
    </button>
  );
}
