// A product search that offered "Add as a new product" listens for this, so the
// product the owner just added is picked without searching again.
import type { Product } from '../types';

export const PRODUCT_CREATED_EVENT = 'trackoja:product-created';

export function announceProductCreated(product: Product) {
  window.dispatchEvent(new CustomEvent<Product>(PRODUCT_CREATED_EVENT, { detail: product }));
}
