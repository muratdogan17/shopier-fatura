import { orderKvKey, type KvLike, type OrderRecord, type ParasutRequester } from '../customers/sync';
import { ParasutApiError } from '../parasut/client';
import { jsonShape } from '../redact';
import { parseShopierOrder, type ShopierOrder } from '../shopier/types';
import { buildSalesInvoiceBody, computeInvoiceLines, type BuildSkipReason, type InvoiceLine } from './build';
import { resolveProduct, type ProductContext } from './products';
import { buildInvoiceReport, toCents } from './status';

export const MAX_INVOICES_PER_RUN = 15;

/** order:<id> kaydına Faz 1b'de eklenen alanlar. */
export interface InvoiceRecordFields {
	invoiceId?: string;
	invoiceAt?: string;
	/** Paraşüt'ün hesapladığı genel toplam Shopier toplamına eşit mi (yuvarlama kontrolü). */
	invoiceTotalMatches?: boolean | null;
}

export type LinePreview = InvoiceLine & { product: { status: 'found'; id: string } | { status: 'would_create' } };

type Base = { orderId: string; date: string; total: string };

export type DraftOutcome =
	| (Base & { action: 'will_create'; lines: LinePreview[] })
	| (Base & { action: 'created'; invoiceId: string; totalMatches: boolean | null; parasutTotal: string | null; productsCreated: string[] })
	| (Base & { action: 'already_exists'; invoiceId: string })
	| (Base & { action: 'skipped'; reason: BuildSkipReason | 'needs_review' | 'no_contact' | 'contact_review'; detail: string })
	| (Base & { action: 'not_selected' })
	| (Base & { action: 'error'; error: string });

export interface DraftParams {
	apply: boolean;
	/** Yalnızca bu sipariş için fatura oluştur (ilk deneme). */
	only?: string;
}

export interface DraftDeps {
	rawOrders: unknown[];
	kv: KvLike;
	parasut: ParasutRequester;
	vatRate: number;
	now?: () => Date;
}

export interface DraftResult {
	outcomes: DraftOutcome[];
	/** Zaten faturası olan (Paraşüt'te eşleşen) sipariş sayısı. */
	alreadyInvoiced: number;
	remaining: number;
}

async function readRecord(kv: KvLike, orderId: string): Promise<(Partial<OrderRecord> & InvoiceRecordFields) | null> {
	const raw = await kv.get(orderKvKey(orderId));
	return raw ? (JSON.parse(raw) as Partial<OrderRecord> & InvoiceRecordFields) : null;
}

async function saveInvoice(kv: KvLike, orderId: string, fields: InvoiceRecordFields): Promise<void> {
	const current = (await readRecord(kv, orderId)) ?? {};
	await kv.put(orderKvKey(orderId), JSON.stringify({ ...current, ...fields }));
}

const errText = (err: unknown) => (err instanceof Error ? `${err.name}: ${err.message}` : String(err));

/**
 * Faturası olmayan (Fatura durumu: "Faturası yok") ödenmiş siparişler için
 * Paraşüt'te TASLAK satış faturası oluşturur. Resmileştirme yapılmaz.
 *
 * Güvenceler:
 * - Paraşüt'te eşleşen faturası olan ya da "Kontrol et" çıkan siparişe dokunulmaz.
 * - KV'de invoiceId varsa tekrar oluşturulmaz.
 * - external_reference_key (sipariş ID'sinden UUIDv5) ile Paraşüt ikinci faturayı reddeder;
 *   bu durumda mevcut fatura ID'si kaydedilir.
 * - POST 5xx/ağ hatasında tekrar denenmez (ParasutClient).
 * - Deneme modunda Paraşüt'te ürün de oluşturulmaz; yalnızca hangi ürünün oluşturulacağı gösterilir.
 */
export async function createDraftInvoices(deps: DraftDeps, params: DraftParams): Promise<DraftResult> {
	const rows = await buildInvoiceReport({ listOrders: async () => deps.rawOrders, kv: deps.kv, parasut: deps.parasut });

	const orders = new Map<string, ShopierOrder>();
	for (const r of deps.rawOrders) {
		const p = parseShopierOrder(r);
		if (p.ok) orders.set(p.order.id, p.order);
	}

	const productCtx: ProductContext = { kv: deps.kv, parasut: deps.parasut, dryRun: !params.apply, runCache: new Map() };
	const outcomes: DraftOutcome[] = [];
	let alreadyInvoiced = 0;
	let processed = 0;
	let remaining = 0;

	for (const row of [...rows].sort((a, b) => a.date.localeCompare(b.date) || a.orderId.localeCompare(b.orderId))) {
		const base: Base = { orderId: row.orderId, date: row.date, total: row.total };
		if (row.state === 'invoiced_draft' || row.state === 'invoiced_formalized' || row.state === 'marked') {
			alreadyInvoiced++;
			continue;
		}
		if (row.state === 'ambiguous') {
			outcomes.push({ ...base, action: 'skipped', reason: 'needs_review', detail: `${row.candidates} olası fatura var; Fatura durumu sekmesinden kontrol edin` });
			continue;
		}
		if (row.state === 'no_contact') {
			outcomes.push({ ...base, action: 'skipped', reason: 'no_contact', detail: 'önce müşteri aktarımı' });
			continue;
		}
		if (row.state === 'contact_review') {
			outcomes.push({ ...base, action: 'skipped', reason: 'contact_review', detail: 'müşteri onayı bekliyor' });
			continue;
		}
		if (row.state === 'error') {
			outcomes.push({ ...base, action: 'error', error: row.error ?? 'fatura durumu okunamadı' });
			continue;
		}
		if (row.state !== 'no_invoice') {
			outcomes.push({ ...base, action: 'error', error: `beklenmeyen durum: ${row.state}` });
			continue;
		}

		// state === 'no_invoice'
		const order = orders.get(row.orderId);
		if (!order || !row.contactId) {
			outcomes.push({ ...base, action: 'error', error: 'sipariş ya da müşteri bulunamadı' });
			continue;
		}
		const record = await readRecord(deps.kv, order.id);
		if (record?.invoiceId) {
			outcomes.push({ ...base, action: 'already_exists', invoiceId: record.invoiceId });
			continue;
		}

		const computed = computeInvoiceLines(order, deps.vatRate);
		if (!computed.ok) {
			outcomes.push({ ...base, action: 'skipped', reason: computed.reason, detail: computed.detail });
			continue;
		}

		if (!params.apply) {
			try {
				const lines: LinePreview[] = [];
				for (const l of computed.lines) {
					const r = await resolveProduct({ code: l.productCode, name: l.description, vatRate: l.vatRate }, productCtx);
					lines.push({ ...l, product: r.status === 'would_create' ? { status: 'would_create' } : { status: 'found', id: r.id } });
				}
				outcomes.push({ ...base, action: 'will_create', lines });
			} catch (err) {
				outcomes.push({ ...base, action: 'error', error: `Ürün aranamadı: ${errText(err)}` });
			}
			continue;
		}
		if (params.only && params.only !== order.id) {
			outcomes.push({ ...base, action: 'not_selected' });
			continue;
		}
		if (processed >= MAX_INVOICES_PER_RUN) {
			remaining++;
			outcomes.push({ ...base, action: 'not_selected' });
			continue;
		}
		processed++;

		// Ürünleri çöz / oluştur. Ürün oluşturulup fatura başarısız olursa ürün kalır;
		// sonraki çalıştırmada kodla bulunur, tekrar oluşturulmaz.
		const productIds = new Map<string, string>();
		const productsCreated: string[] = [];
		try {
			for (const l of computed.lines) {
				if (productIds.has(l.productCode)) continue;
				const r = await resolveProduct({ code: l.productCode, name: l.description, vatRate: l.vatRate }, productCtx);
				if (r.status === 'would_create') throw new Error('ürün oluşturulamadı');
				productIds.set(l.productCode, r.id);
				if (r.status === 'created') productsCreated.push(l.productCode);
			}
		} catch (err) {
			outcomes.push({ ...base, action: 'error', error: `Paraşüt ürünü hazırlanamadı: ${errText(err)}` });
			continue;
		}

		const body = await buildSalesInvoiceBody(order, row.contactId, computed.lines, productIds);
		const at = (deps.now?.() ?? new Date()).toISOString();
		try {
			const res = await deps.parasut.request<{ data: { id: string; attributes?: { net_total?: unknown } } }>('POST', '/sales_invoices', { body });
			const invoiceId = String(res.data.id);
			const parasutCents = toCents(res.data.attributes?.net_total);
			const totalMatches = parasutCents === null ? null : parasutCents === computed.expectedTotalCents;
			await saveInvoice(deps.kv, order.id, { invoiceId, invoiceAt: at, invoiceTotalMatches: totalMatches });
			outcomes.push({
				...base,
				action: 'created',
				invoiceId,
				totalMatches,
				parasutTotal: parasutCents === null ? null : (parasutCents / 100).toFixed(2),
				productsCreated,
			});
		} catch (err) {
			if (err instanceof ParasutApiError && err.existingSalesInvoiceId) {
				await saveInvoice(deps.kv, order.id, { invoiceId: err.existingSalesInvoiceId, invoiceAt: at, invoiceTotalMatches: null });
				outcomes.push({ ...base, action: 'already_exists', invoiceId: err.existingSalesInvoiceId });
			} else {
				if (err instanceof ParasutApiError) {
					// Teşhis: Paraşüt'ün hata yapısı ve gönderdiğimiz gövdenin yapısı (değerler yok).
					console.warn('parasut.sales_invoice.rejected', {
						orderId: order.id,
						status: err.status,
						errors: err.errors,
						responseShape: err.bodyShape,
						requestShape: jsonShape(body),
					});
				}
				outcomes.push({ ...base, action: 'error', error: errText(err) });
			}
		}
	}

	return { outcomes, alreadyInvoiced, remaining };
}
