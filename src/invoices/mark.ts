/**
 * Panel → "Faturalı işaretle": otomatik eşleştirmenin bulamadığı (ör. faturası
 * başka/mükerrer bir müşteri kartında kesilmiş) siparişi, Paraşüt fatura ID'si
 * ile elle faturalı sayar. Paraşüt'e yalnızca okuma isteği atılır.
 *
 * İşaretli sipariş: fatura durumu "Elle işaretlendi", taslak fatura oluşturma ve
 * günlük cron onu atlar (order:<id>.invoiceId dolu).
 */
import { orderKvKey, type KvLike, type ParasutRequester } from '../customers/sync';
import { ParasutApiError } from '../parasut/client';
import type { InvoiceRecordFields } from './create';
import { toCents, type MarkedInvoice } from './status';

type StoredRecord = { contactId?: string; contactAt?: string; markedInvoice?: MarkedInvoice } & InvoiceRecordFields;

export type MarkResult =
	| { ok: true; invoiceId: string; invoiceNo: string | null }
	| {
			ok: false;
			reason: 'not_found' | 'not_invoice' | 'other_order' | 'amount_mismatch' | 'already_has_invoice' | 'already_marked';
			detail: string;
	  };

export interface MarkDeps {
	kv: KvLike;
	parasut: ParasutRequester;
	now?: () => Date;
}

async function readRecord(kv: KvLike, orderId: string): Promise<StoredRecord> {
	const raw = await kv.get(orderKvKey(orderId));
	return raw ? (JSON.parse(raw) as StoredRecord) : {};
}

const tl = (cents: number) => (cents / 100).toFixed(2);

/** order: Shopier'de bulunmuş ödenmiş sipariş (ID ve toplam). */
export async function markOrderInvoiced(order: { id: string; total: string }, invoiceId: string, deps: MarkDeps): Promise<MarkResult> {
	const record = await readRecord(deps.kv, order.id);
	if (record.markedInvoice) return { ok: false, reason: 'already_marked', detail: `zaten #${record.markedInvoice.id} ile işaretli` };
	if (record.invoiceId) return { ok: false, reason: 'already_has_invoice', detail: `bu siparişe zaten #${record.invoiceId} faturası kayıtlı` };

	let attrs: Record<string, unknown>;
	try {
		const res = await deps.parasut.request<{ data?: { id?: unknown; attributes?: Record<string, unknown> } }>('GET', `/sales_invoices/${invoiceId}`);
		attrs = res.data?.attributes ?? {};
	} catch (err) {
		if (err instanceof ParasutApiError && err.status === 404) return { ok: false, reason: 'not_found', detail: `Paraşüt'te #${invoiceId} numaralı satış faturası yok` };
		throw err;
	}

	if (attrs.item_type !== undefined && attrs.item_type !== 'invoice') {
		return { ok: false, reason: 'not_invoice', detail: `#${invoiceId} bir satış faturası değil (${String(attrs.item_type)})` };
	}
	const orderNo = typeof attrs.order_no === 'string' ? attrs.order_no.trim() : '';
	if (orderNo && orderNo !== order.id) {
		return { ok: false, reason: 'other_order', detail: `#${invoiceId} faturasının Sipariş No alanı başka bir siparişi gösteriyor (${orderNo})` };
	}
	const invoiceCents = toCents(attrs.net_total);
	const orderCents = toCents(order.total);
	if (invoiceCents === null || orderCents === null || invoiceCents !== orderCents) {
		return {
			ok: false,
			reason: 'amount_mismatch',
			detail: `faturanın genel toplamı (${invoiceCents === null ? '?' : tl(invoiceCents)}) sipariş toplamıyla (${orderCents === null ? '?' : tl(orderCents)}) tutmuyor`,
		};
	}

	const invoiceNo = typeof attrs.invoice_no === 'string' && attrs.invoice_no.trim() ? attrs.invoice_no.trim() : null;
	const at = (deps.now?.() ?? new Date()).toISOString();
	const next: StoredRecord = { ...record, markedInvoice: { id: invoiceId, invoiceNo, at }, invoiceId, invoiceAt: at, invoiceTotalMatches: true };
	await deps.kv.put(orderKvKey(order.id), JSON.stringify(next));
	return { ok: true, invoiceId, invoiceNo };
}

/** İşareti kaldırır; sipariş yeniden "faturası yok" listesine döner. */
export async function unmarkOrderInvoiced(orderId: string, kv: KvLike): Promise<boolean> {
	const record = await readRecord(kv, orderId);
	if (!record.markedInvoice) return false;
	const { markedInvoice, ...rest } = record;
	if (rest.invoiceId === markedInvoice.id) {
		delete rest.invoiceId;
		delete rest.invoiceAt;
		delete rest.invoiceTotalMatches;
	}
	if (Object.keys(rest).length === 0) await kv.delete(orderKvKey(orderId));
	else await kv.put(orderKvKey(orderId), JSON.stringify(rest));
	return true;
}
