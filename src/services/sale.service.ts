// services/sale.service.ts
// Sales (checkout, receipts, sales history) service

import { supabase } from '../config/supabase';
import { UsetallyService } from './usetally.service';
import { CatalogService } from './catalog.service';
import { piecesOf } from '../utils/packs';
import type {
  Sale,
  SaleItem,
  SalePayment,
  SaleStatus,
  CreateSaleRequest,
  Refund,
  ProcessRefundRequest,
  VerificationStatus,
  PendingSalePayment,
  RecentRefund,
} from '../types';

export interface SaleFilters {
  status?: SaleStatus;
  dateFrom?: string;
  dateTo?: string;
  /** newest first; at most this many */
  limit?: number;
  /** also each sale's item count, how it was paid and the customer's name (for the history list) */
  withDetails?: boolean;
}

/** PostgREST could not find a function with these arguments (an older database) */
const isMissingFunction = (e: { code?: string; message?: string }) =>
  e.code === 'PGRST202' || /could not find the function|function .* does not exist/i.test(e.message ?? '');

export class SaleService {
  /**
   * Complete a checkout. The database function create_sale atomically creates
   * the sale, its line items and payments, and the corresponding 'sale'
   * inventory movements, enforcing the sales:create permission and stock rules.
   */
  static async createSale(storeId: string, request: CreateSaleRequest): Promise<Sale> {
    try {
      const args = {
        p_store_id: storeId,
        p_items: request.items.map((item) => ({
          productId: item.productId,
          ...(item.variantId ? { variantId: item.variantId } : {}),
          ...(item.unit === 'pack' || item.unit === 'carton' ? { unit: item.unit } : {}),
          ...(item.price === 'wholesale' ? { price: 'wholesale' } : {}),
          quantity: item.quantity,
          discountAmount: item.discountAmount ?? 0,
        })),
        p_payments: request.payments.map((payment) => ({
          method: payment.method,
          amount: payment.amount,
          reference: payment.reference ?? null,
          verificationStatus: payment.pending ? 'pending' : 'verified',
        })),
        p_customer_name: request.customerName ?? null,
        p_customer_phone: request.customerPhone ?? null,
        p_discount_total: request.discountTotal ?? 0,
        p_notes: request.notes ?? null,
        p_customer_id: request.customerId ?? null,
      };
      // create_sale records a sale once per clientSaleId and takes lot stock in
      // the same step. A database without that update (step 17) doesn't know
      // p_client_sale_id: fall back to the old call and allocate lots after.
      let { data, error } = await supabase.rpc('create_sale', { ...args, p_client_sale_id: request.clientSaleId ?? null });
      let lotsDone = !error;
      if (error && isMissingFunction(error)) {
        ({ data, error } = await supabase.rpc('create_sale', args));
        lotsDone = false;
      }

      if (error) throw error;
      if (!data) throw new Error('The sale was not recorded');

      if (!lotsDone) {
        const { error: allocationError } = await supabase.rpc('allocate_lots_for_sale', { p_sale_id: data.id });
        if (allocationError) console.error(`Stock allocation failed for sale ${data.id}; lot stock needs reconciling:`, allocationError);
      }

      // Connected to Usetally: send the sale now instead of at the next minute
      UsetallyService.nudgeSync(storeId);
      // the register's cached catalogue shows the new stock at once
      void CatalogService.applySale(storeId, request.items.map((i) => ({ productId: i.productId, variantId: i.variantId ?? null, quantity: piecesOf(i) })));
      return this.getSale(data.id);
    } catch (error) {
      console.error('Create sale error:', error);
      throw error;
    }
  }

  /**
   * List sales for a store, most recent first.
   */
  static async getSales(storeId: string, filters?: SaleFilters): Promise<Sale[]> {
    try {
      let query = supabase
        .from('sales')
        .select(filters?.withDetails ? '*, sale_items(quantity), sale_payments(method), customers(name)' : '*')
        .eq('store_id', storeId)
        .order('created_at', { ascending: false });

      if (filters?.status) {
        query = query.eq('status', filters.status);
      }

      if (filters?.dateFrom) {
        query = query.gte('created_at', filters.dateFrom);
      }

      if (filters?.dateTo) {
        query = query.lte('created_at', filters.dateTo);
      }

      if (filters?.limit) {
        query = query.limit(filters.limit);
      }

      const { data, error } = await query;

      if (error) throw error;
      return data ? data.map((s: any) => {
        const sale = this.mapSaleData(s);
        if (filters?.withDetails) {
          sale.items = (s.sale_items ?? []).map((i: any) => ({ quantity: Number(i.quantity) }) as SaleItem);
          sale.payments = (s.sale_payments ?? []).map((p: any) => ({ method: p.method }) as SalePayment);
          if (!sale.customerName && s.customers?.name) sale.customerName = s.customers.name;
        }
        return sale;
      }) : [];
    } catch (error) {
      console.error('Get sales error:', error);
      throw error;
    }
  }

  /**
   * Get a single sale with its line items and payments.
   */
  static async getSale(saleId: string): Promise<Sale> {
    try {
      const { data, error } = await supabase
        .from('sales')
        .select('*, sale_items(*), sale_payments(*), refunds(*)')
        .eq('id', saleId)
        .single();

      if (error) throw error;
      if (!data) throw new Error('Sale not found');

      const sale = this.mapSaleData(data);
      sale.items = (data.sale_items ?? []).map((item: any) => this.mapSaleItemData(item));
      sale.payments = (data.sale_payments ?? []).map((payment: any) => this.mapSalePaymentData(payment));
      sale.refunds = (data.refunds ?? [])
        .map((refund: any) => this.mapRefundData(refund))
        .sort((a: Refund, b: Refund) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

      return sale;
    } catch (error) {
      console.error('Get sale error:', error);
      throw error;
    }
  }

  static async getCashierName(saleId: string): Promise<string> {
    const { data, error } = await supabase.rpc('sale_cashier_name', { p_sale_id: saleId });
    if (error) throw error;
    return data ?? 'Staff member';
  }

  /**
   * Void a completed sale. The database function void_sale reverses stock via
   * 'return' movements and marks the sale as voided, enforcing sales:void.
   */
  static async voidSale(saleId: string, reason: string): Promise<Sale> {
    try {
      const { data, error } = await supabase.rpc('void_sale', {
        p_sale_id: saleId,
        p_reason: reason,
      });

      if (error) throw error;
      if (!data) throw new Error('Failed to void sale');

      const voided = await this.getSale(data.id);
      // Connected to Usetally: the invoice there is voided too
      if (voided.storeId) UsetallyService.nudgeSync(voided.storeId);
      return voided;
    } catch (error) {
      console.error('Void sale error:', error);
      throw error;
    }
  }

  /**
   * Process a full or partial refund against a completed sale. The database
   * function process_refund optionally returns items to stock and reverses a
   * proportional share of any credit/loyalty impact, enforcing sales:refund.
   */
  static async processRefund(saleId: string, request: ProcessRefundRequest): Promise<Refund> {
    try {
      const { data, error } = await supabase.rpc('process_refund', {
        p_sale_id: saleId,
        p_amount: request.amount,
        p_reason: request.reason,
        p_method: request.method,
        p_items: request.items && request.items.length > 0 ? request.items : null,
      });

      if (error) throw error;
      if (!data) throw new Error('Failed to process refund');

      return this.mapRefundData(data);
    } catch (error) {
      console.error('Process refund error:', error);
      throw error;
    }
  }

  /**
   * Mark a pending sale payment as verified or rejected, enforcing
   * sales:refund.
   */
  static async verifySalePayment(paymentId: string, status: 'verified' | 'rejected'): Promise<SalePayment> {
    try {
      const { data, error } = await supabase.rpc('verify_sale_payment', {
        p_payment_id: paymentId,
        p_status: status,
      });

      if (error) throw error;
      if (!data) throw new Error('Failed to update payment verification');

      return this.mapSalePaymentData(data);
    } catch (error) {
      console.error('Verify sale payment error:', error);
      throw error;
    }
  }

  /**
   * List sale payments awaiting verification across the store, most recent
   * first, enforcing sales:refund.
   */
  static async getPendingPayments(storeId: string): Promise<PendingSalePayment[]> {
    try {
      const { data, error } = await supabase.rpc('list_pending_sale_payments', {
        p_store_id: storeId,
      });

      if (error) throw error;
      return (data ?? []).map((row: any) => this.mapPendingPaymentData(row));
    } catch (error) {
      console.error('Get pending payments error:', error);
      throw error;
    }
  }

  /**
   * List the store's most recent refunds, enforcing sales:refund.
   */
  static async getRecentRefunds(storeId: string, limit?: number): Promise<RecentRefund[]> {
    try {
      const { data, error } = await supabase.rpc('list_recent_refunds', {
        p_store_id: storeId,
        p_limit: limit ?? 50,
      });

      if (error) throw error;
      return (data ?? []).map((row: any) => this.mapRecentRefundData(row));
    } catch (error) {
      console.error('Get recent refunds error:', error);
      throw error;
    }
  }

  /** Exact count for a dashboard period; the recent-refunds list is capped. */
  static async getRefundCount(storeId: string, from: string, to: string): Promise<number> {
    const { count, error } = await supabase
      .from('refunds')
      .select('id', { count: 'exact', head: true })
      .eq('store_id', storeId)
      .gte('created_at', from)
      .lt('created_at', to);
    if (error) throw error;
    return count ?? 0;
  }

  /**
   * Attach restaurant order metadata to a sale immediately after creation.
   */
  static async setOrderMeta(
    saleId: string,
    orderType: string,
    orderStatus: string,
    tableNumber?: string
  ): Promise<void> {
    try {
      const { error } = await supabase
        .from('sales')
        .update({ order_type: orderType, order_status: orderStatus, table_number: tableNumber ?? null })
        .eq('id', saleId);
      if (error) throw error;
    } catch (error) {
      console.error('Set order meta error:', error);
      throw error;
    }
  }

  /**
   * Advance a restaurant order to its next status stage.
   */
  static async advanceOrderStatus(saleId: string, nextStatus: string): Promise<void> {
    try {
      const { error } = await supabase
        .from('sales')
        .update({ order_status: nextStatus })
        .eq('id', saleId);
      if (error) throw error;
    } catch (error) {
      console.error('Advance order status error:', error);
      throw error;
    }
  }

  /**
   * Fetch today's restaurant orders for the kitchen queue.
   */
  static async getKitchenOrders(storeId: string): Promise<Sale[]> {
    try {
      const todayStart = new Date();
      todayStart.setHours(0, 0, 0, 0);
      const { data, error } = await supabase
        .from('sales')
        .select('*, sale_items(*)')
        .eq('store_id', storeId)
        .neq('order_type', 'standard')
        .not('order_status', 'is', null)
        .gte('created_at', todayStart.toISOString())
        .order('created_at', { ascending: true });

      if (error) throw error;
      return (data ?? []).map((s) => {
        const sale = this.mapSaleData(s);
        sale.items = (s.sale_items ?? []).map((item: any) => this.mapSaleItemData(item));
        return sale;
      });
    } catch (error) {
      console.error('Get kitchen orders error:', error);
      throw error;
    }
  }

  private static mapSaleData(data: any): Sale {
    return {
      id: data.id,
      storeId: data.store_id,
      saleNumber: data.sale_number,
      status: data.status,
      customerId: data.customer_id,
      customerName: data.customer_name,
      customerPhone: data.customer_phone,
      subtotal: Number(data.subtotal),
      discountTotal: Number(data.discount_total),
      taxTotal: Number(data.tax_total),
      total: Number(data.total),
      amountPaid: Number(data.amount_paid),
      changeDue: Number(data.change_due),
      refundedAmount: Number(data.refunded_amount ?? 0),
      loyaltyPointsEarned: Number(data.loyalty_points_earned ?? 0),
      notes: data.notes,
      orderType: data.order_type ?? 'standard',
      orderStatus: data.order_status ?? undefined,
      tableNumber: data.table_number ?? undefined,
      createdBy: data.created_by,
      createdAt: data.created_at,
      voidedAt: data.voided_at,
      voidedBy: data.voided_by,
      voidReason: data.void_reason,
    };
  }

  private static mapSaleItemData(data: any): SaleItem {
    return {
      id: data.id,
      saleId: data.sale_id,
      productId: data.product_id,
      productName: data.product_name,
      sku: data.sku,
      quantity: Number(data.quantity),
      unitPrice: Number(data.unit_price),
      taxRate: Number(data.tax_rate),
      taxAmount: Number(data.tax_amount),
      discountAmount: Number(data.discount_amount),
      lineTotal: Number(data.line_total),
      refundedQuantity: Number(data.refunded_quantity ?? 0),
      ...(data.price_tier === 'wholesale' ? { priceTier: 'wholesale' as const } : {}),
      ...(data.pack_qty != null ? { packQty: Number(data.pack_qty), packName: data.pack_name || 'Pack', packSize: Number(data.pack_size), packPrice: Number(data.pack_price) } : {}),
      createdAt: data.created_at,
    };
  }

  private static mapSalePaymentData(data: any): SalePayment {
    return {
      id: data.id,
      saleId: data.sale_id,
      method: data.method,
      amount: Number(data.amount),
      reference: data.reference,
      provider: data.provider ?? undefined,
      merchantAttemptId: data.merchant_attempt_id ?? undefined,
      verificationStatus: (data.verification_status ?? 'verified') as VerificationStatus,
      verifiedBy: data.verified_by,
      verifiedAt: data.verified_at,
      createdAt: data.created_at,
    };
  }

  private static mapRefundData(data: any): Refund {
    return {
      id: data.id,
      storeId: data.store_id,
      saleId: data.sale_id,
      amount: Number(data.amount),
      reason: data.reason,
      method: data.method,
      items: data.items ?? undefined,
      createdBy: data.created_by,
      createdAt: data.created_at,
    };
  }

  private static mapPendingPaymentData(data: any): PendingSalePayment {
    return {
      id: data.id,
      saleId: data.sale_id,
      saleNumber: data.sale_number,
      method: data.method,
      amount: Number(data.amount),
      reference: data.reference,
      createdAt: data.created_at,
    };
  }

  private static mapRecentRefundData(data: any): RecentRefund {
    return {
      id: data.id,
      saleId: data.sale_id,
      saleNumber: data.sale_number,
      amount: Number(data.amount),
      reason: data.reason,
      method: data.method,
      createdByEmail: data.created_by_email,
      createdAt: data.created_at,
    };
  }
}
