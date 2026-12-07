// Every named call that has moved to D1. Each area keeps its own module; this
// file only collects them.
import type { RpcHandler } from '../data/rpc';
import { rpcs as selling } from './selling';
import { rpcs as tills } from './tills';
import { rpcs as stock } from './stock';
import { rpcs as team } from './team';
import { rpcs as billing } from './billing';
import { rpcs as devices } from './devices';
import { rpcs as reports } from './reports';
import { rpcs as platformAdmin } from './platform-admin';
import { rpcs as platformCommerce } from './platform-commerce';
import { serviceRpcs as billingService } from './billing';
import { serviceRpcs as devicesService } from './devices';
import { serviceRpcs as reportsService } from './reports';
import { serviceRpcs as jobsService } from './jobs';

export const ALL_RPCS: Record<string, RpcHandler> = {
  ...selling, ...tills, ...stock, ...team, ...billing, ...devices, ...reports, ...platformAdmin, ...platformCommerce,
};

/** Calls only TrackOja's own server functions may make (Postgres: granted to the service role only) */
export const SERVICE_RPCS: Record<string, RpcHandler> = { ...billingService, ...devicesService, ...reportsService, ...jobsService };
