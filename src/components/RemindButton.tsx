import { useEffect, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { StoreService } from '../services/store.service';
import { VariantService } from '../services/variant.service';
import { btn, cn } from './kit';
import { payToOf, reminderMessage, whatsappLink, type PayTo } from '../utils/whatsapp';

/** Store name for messages, fetched once per page. */
export function useStoreName(): string {
  const { profile } = useAuth();
  const [name, setName] = useState('');
  useEffect(() => {
    if (!profile?.currentStoreId) return;
    StoreService.getStore(profile.currentStoreId).then((s) => setName(s.name)).catch(() => {});
  }, [profile?.currentStoreId]);
  return name;
}

/** The shop's bank account for messages, read once per shop and kept for the visit */
const payToCache = new Map<string, Promise<PayTo | null>>();
export function useShopPayTo(): PayTo | null {
  const { profile } = useAuth();
  const storeId = profile?.currentStoreId;
  const [payTo, setPayTo] = useState<PayTo | null>(null);
  useEffect(() => {
    if (!storeId) return;
    let active = true;
    if (!payToCache.has(storeId)) payToCache.set(storeId, StoreService.getStoreSettings(storeId).then(payToOf).catch(() => null));
    void payToCache.get(storeId)!.then((p) => { if (active) setPayTo(p); });
    return () => { active = false; };
  }, [storeId]);
  return payTo;
}
/** Forget the cached account after it's changed in Settings */
export function forgetShopPayTo(storeId: string) { payToCache.delete(storeId); }

/**
 * "Remind on WhatsApp": opens WhatsApp with a polite note about what they owe,
 * and records the reminder in the activity log. Nothing is sent by TrackOja.
 */
export function RemindButton({ customer, storeName, size = 'md', className }: {
  customer: { id: string; name: string; phone?: string | null; balance: number }; storeName: string; size?: 'sm' | 'md'; className?: string;
}) {
  const payTo = useShopPayTo();
  if (customer.balance <= 0) return null;
  const href = whatsappLink(customer.phone ?? null, reminderMessage({ customerName: customer.name, storeName: storeName || 'our shop', amount: customer.balance, payTo }));
  return (
    <a className={cn(btn('outline', size), className)} href={href} target="_blank" rel="noopener noreferrer"
      onClick={() => { void VariantService.logReminder(customer.id).catch(() => undefined); }}>
      Remind on WhatsApp
    </a>
  );
}
