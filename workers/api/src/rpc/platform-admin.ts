// Named calls for the platform dashboard (platform admins, developer mode,
// support sessions, support notes, settings, notification templates, keys for
// outside services, and the dashboard's own reads), rewritten from the Postgres
// functions. See kit.ts. Triggers for these tables live in
// migrations/0170_platform_admin.sql.
import type { RpcHandler } from '../data/rpc';
import { adminRpcs } from './platform-admin/admins';
import { developerRpcs } from './platform-admin/developer';
import { settingsRpcs } from './platform-admin/settings';
import { keyRpcs } from './platform-admin/keys';
import { dashboardRpcs } from './platform-admin/dashboard';
import { signupRpcs } from './platform-admin/signups';
import { speedRpcs } from './platform-admin/speed';

// The Worker wires these up: setKeysEncryptionKey(env.KEYS_ENCRYPTION_KEY) on
// each request, and serverIntegrationKeys(env.DB) where it loads service keys.
export { setKeysEncryptionKey, serverIntegrationKeys } from './platform-admin/keys';

export const rpcs: Record<string, RpcHandler> = {
  ...adminRpcs, ...developerRpcs, ...settingsRpcs, ...keyRpcs, ...dashboardRpcs, ...signupRpcs, ...speedRpcs,
};
