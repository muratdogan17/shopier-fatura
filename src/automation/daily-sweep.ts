/**
 * Günlük güvenlik ağı (cron): son SWEEP_DAYS gündeki ödenmiş siparişlerden
 * faturası olmayanlar için panelle aynı akışı çalıştırır:
 *   1a müşteri bul/oluştur → 1b taslak satış faturası.
 * Webhook bir siparişi kaçırırsa (hata, Paraşüt bağlantısı düşmüş vb.) en geç
 * ertesi gün yakalanır. Resmileştirme yapılmaz.
 */
import { runBackfill } from '../admin/backfill';
import type { ContactDefaults } from '../customers/normalize';
import { orderKvKey, type KvLike, type ParasutRequester } from '../customers/sync';
import { createDraftInvoices } from '../invoices/create';
import { parseShopierOrder } from '../shopier/types';

/** Geriye bakılan gün sayısı (TR yerel tarihi). */
export const SWEEP_DAYS = 7;
/**
 * Bir çalıştırmada en fazla bu kadar sipariş ele alınır (eskiden yeniye).
 * Workers Free: çalıştırma başına 50 dış alt istek; sipariş başına 1a+1b
 * birkaç istek tuttuğu için düşük tutuldu. Kalanlar ertesi gün işlenir.
 */
export const SWEEP_MAX_ORDERS = 8;

export interface SweepDeps {
	listOrders: () => Promise<unknown[]>;
	kv: KvLike;
	parasut: ParasutRequester;
	vatRate: number;
	contactDefaults: ContactDefaults;
	now?: () => Date;
}

export interface SweepSummary {
	since: string;
	/** Penceredeki, KV'de faturası kayıtlı olmayan ödenmiş sipariş sayısı. */
	candidates: number;
	/** Bu çalıştırmaya alınmayan (sonraki güne kalan) sipariş sayısı. */
	deferred: number;
	contacts: Array<{ orderId: string; action: string; error?: string }>;
	invoices: Array<{ orderId: string; action: string; invoiceId?: string; totalMatches?: boolean | null; reason?: string; error?: string }>;
}

/** now'dan `days` gün önce, TR saatine göre YYYY-MM-DD. */
export function trDateDaysAgo(now: Date, days: number): string {
	const d = new Date(now.getTime() - days * 24 * 3600 * 1000);
	return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul' }).format(d);
}

export async function runDailySweep(deps: SweepDeps): Promise<SweepSummary> {
	const since = trDateDaysAgo(deps.now?.() ?? new Date(), SWEEP_DAYS);
	const raw = await deps.listOrders();

	// Penceredeki ödenmiş siparişlerden KV'de faturası kayıtlı olmayanlar.
	// (Elle kesilmiş faturası olanlar da burada kalır; 1b onları eşleştirip atlar.)
	const pending: Array<{ raw: unknown; id: string; date: string }> = [];
	for (const r of raw) {
		const p = parseShopierOrder(r);
		if (!p.ok || p.order.paymentStatus !== 'paid') continue;
		if (p.order.dateCreated.slice(0, 10) < since) continue;
		const rec = await deps.kv.get(orderKvKey(p.order.id));
		if (rec && (JSON.parse(rec) as { invoiceId?: string }).invoiceId) continue;
		pending.push({ raw: r, id: p.order.id, date: p.order.dateCreated });
	}
	pending.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
	const batch = pending.slice(0, SWEEP_MAX_ORDERS).map((p) => p.raw);

	const summary: SweepSummary = { since, candidates: pending.length, deferred: pending.length - batch.length, contacts: [], invoices: [] };
	if (batch.length === 0) return summary;

	// 1a: müşteri. runCache aynı müşterinin ikinci siparişini tekrar aratmaz.
	const contacts = await runBackfill(
		{ since, limit: SWEEP_MAX_ORDERS, dryRun: false },
		{ listOrders: async () => batch, kv: deps.kv, parasut: deps.parasut, contactDefaults: deps.contactDefaults },
	);
	summary.contacts = contacts.outcomes.map((o) => ({ orderId: o.orderId, action: o.action, ...('error' in o ? { error: o.error } : {}) }));

	// 1b: taslak fatura (yalnızca "Faturası yok" olanlar; createDraftInvoices kendi içinde süzer).
	const invoices = await createDraftInvoices({ rawOrders: batch, kv: deps.kv, parasut: deps.parasut, vatRate: deps.vatRate, now: deps.now }, { apply: true });
	summary.invoices = invoices.outcomes.map((o) => ({
		orderId: o.orderId,
		action: o.action,
		...('invoiceId' in o ? { invoiceId: o.invoiceId } : {}),
		...('totalMatches' in o ? { totalMatches: o.totalMatches } : {}),
		...('reason' in o ? { reason: o.reason } : {}),
		...('error' in o ? { error: o.error } : {}),
	}));
	return summary;
}
