import { useAuth } from '../contexts/AuthContext';
import { useAppNav } from '../hooks/useAppNav';
import { CommandSearch, type CommandSearchItem } from './CommandSearch';

export function MerchantCommandSearch() {
  const { profile } = useAuth();
  const { allItems } = useAppNav();
  const items: CommandSearchItem[] = allItems.map((item) => ({
    id: item.to.replace(/\W+/g, '-') || 'home',
    label: item.label,
    description: `Open ${item.label.toLocaleLowerCase()}`,
    group: 'Workspace',
    to: item.to,
  }));
  if (profile?.isPlatformAdmin) items.push({ id: 'platform', label: 'Admin console', description: 'Open the TrackOja admin console', group: 'Administration', to: '/admin' });
  return <CommandSearch items={items} label="Search pages and actions" />;
}
