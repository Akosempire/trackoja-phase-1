// Named calls for the platform commerce area (products, plans and plan
// versions, businesses, commercial transactions, subscription adjustments,
// trials, activation keys, sandbox businesses), rewritten from the Postgres
// functions. See kit.ts. The plan version triggers are in
// migrations/0180_platform_commerce.sql.
import type { RpcHandler } from '../data/rpc';
import { catalogRpcs } from './platform-commerce/catalog';
import { businessRpcs } from './platform-commerce/businesses';
import { paymentRpcs } from './platform-commerce/payments';
import { activationRpcs } from './platform-commerce/activation';

export { activationKeyHash } from './platform-commerce/activation';

export const rpcs: Record<string, RpcHandler> = {
  ...catalogRpcs, ...businessRpcs, ...paymentRpcs, ...activationRpcs,
};
