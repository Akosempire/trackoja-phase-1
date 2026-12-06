// Small live counts and dots for the side nav, so people can see where they're
// needed without opening every page. Each one is only fetched for people who
// may see that page, refreshed every two minutes and when the app comes back
// into view. A failed fetch shows nothing rather than a wrong number.
import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { usePermissions } from './usePermissions';
import { ProductService } from '../services/product.service';
import { SaleService } from '../services/sale.service';
import { TillService } from '../services/till.service';
import { OfflineSalesService } from '../services/offlineSales.service';

export interface NavBadge {
  /** a number to show, or none for a dot */
  count?: number;
  tone: 'brand' | 'warn' | 'success';
  /** said to screen readers and shown on hover */
  label: string;
}

const REFRESH_MS = 120_000;

export function useNavBadges(): Record<string, NavBadge> {
  const { profile } = useAuth();
  const { hasPermission, loading } = usePermissions();
  const storeId = profile?.currentStoreId ?? null;
  const [badges, setBadges] = useState<Record<string, NavBadge>>({});
  const canStock = !loading && hasPermission('inventory:view');
  const canPayments = !loading && hasPermission('sales:view_all');
  const canSell = !loading && hasPermission('sales:create');

  const load = useCallback(async () => {
    if (!storeId) { setBadges({}); return; }
    const next: Record<string, NavBadge> = {};
    const offline = OfflineSalesService.getPendingSales(storeId).length;
    if (offline > 0) next['/sales/checkout'] = { count: offline, tone: 'warn', label: `${offline} sale${offline === 1 ? '' : 's'} waiting to send` };
    const [low, pending, till] = await Promise.all([
      canStock ? ProductService.getProducts(storeId, { status: 'active', lowStockOnly: true }).catch(() => null) : null,
      canPayments ? SaleService.getPendingPayments(storeId).catch(() => null) : null,
      canSell ? TillService.current(storeId).catch(() => null) : null,
    ]);
    const lowCount = low?.filter((p) => p.trackInventory && p.stockQty <= p.reorderLevel).length ?? 0;
    if (lowCount > 0) next['/inventory/restock'] = { count: lowCount, tone: 'warn', label: `${lowCount} running low or out of stock` };
    if (pending && pending.length > 0) next['/payments'] = { count: pending.length, tone: 'brand', label: `${pending.length} payment${pending.length === 1 ? '' : 's'} to check` };
    if (till?.status === 'open') next['/till'] = { tone: 'success', label: 'Till is open' };
    setBadges(next);
  }, [storeId, canStock, canPayments, canSell]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void load(); }, REFRESH_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') void load(); };
    document.addEventListener('visibilitychange', onVisible);
    const unsubscribe = OfflineSalesService.subscribe(() => void load());
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); unsubscribe(); };
  }, [load]);

  return badges;
}
