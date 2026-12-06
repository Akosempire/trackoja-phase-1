import { supabase } from '../config/supabase';

/** What the dashboard may know about a key: never its value */
export interface IntegrationKeyStatus {
  name: string;
  /** Last four characters, for long keys only */
  hint: string | null;
  updatedAt: string;
  updatedBy: string | null;
}

/** True when step 18 hasn't been run in Supabase yet */
export function isKeysNotSetUp(err: unknown): boolean {
  const message = typeof err === 'object' && err && 'message' in err ? String((err as { message: unknown }).message) : '';
  return /could not find the function|function .*does not exist|PGRST202/i.test(message);
}

export const IntegrationKeysService = {
  async list(): Promise<IntegrationKeyStatus[]> {
    const { data, error } = await supabase.rpc('platform_integration_keys');
    if (error) throw error;
    return (Array.isArray(data) ? data : []) as IntegrationKeyStatus[];
  },

  async set(name: string, value: string): Promise<void> {
    const { error } = await supabase.rpc('platform_set_integration_key', { p_name: name, p_value: value });
    if (error) throw error;
  },

  async remove(name: string): Promise<void> {
    const { error } = await supabase.rpc('platform_remove_integration_key', { p_name: name });
    if (error) throw error;
  },
};
