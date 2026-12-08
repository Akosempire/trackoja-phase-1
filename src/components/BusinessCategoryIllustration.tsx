import type { BusinessCategory } from '../config/businessModules';
import { ShopArt } from './ShopArt';

/**
 * The same flat brand illustration the landing page uses for each kind of shop.
 * Decorative: the category label next to it gives the name.
 */
export function BusinessCategoryIllustration({ category, compact = false }: { category: BusinessCategory; compact?: boolean }) {
  return (
    <span className={`block shrink-0 ${compact ? 'size-7' : 'mx-auto size-[64px] sm:size-[72px]'}`} aria-hidden="true" data-category={category}>
      <ShopArt id={category} className="block size-full" />
    </span>
  );
}
