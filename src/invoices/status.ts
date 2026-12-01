import { orderKvKey, reviewKvKey, type KvLike, type OrderRecord, type ParasutRequester } from '../customers/sync';
import { parseShopierOrder } from '../shopier/types';

/**
 * Sipariş → Paraşüt satış faturası eşleştirmesi (yalnızca okuma).
 *
 * Kural (karar: 2026-11-24): önce faturanın "Sipariş No" (order_no) alanı
 * Shopier sipariş ID'sine eşit mi; değilse aynı müşteride, sipariş tarihinde
 * ya da sonrasında düzenlenmiş, genel toplamı (net_total) sipariş toplamına
 * eşit bir fatura var mı. Tutar eşleşmesi tek anlamlı değilse "kontrol et".
 * Resmileşme: faturanın active_e_document ilişkisi doluysa.
 */

export type InvoiceState =
	| 'no_contact'
	/** Ad soyadı tutan müşteri var; panelden "bağla / yeni oluştur" kararı bekleniyor. */
	| 'contact_review'
	| 'no_invoice'
	| 'ambiguous'
	| 'invoiced_draft'
	| 'invoiced_formalized'
	/** Panelden Paraşüt fatura ID'siyle elle "faturalı" işaretlendi. */
	| 'marked'
	| 'error';

/** order:<id> kaydında elle işaretleme (panel → Faturalı işaretle). */
export interface MarkedInvoice {
	id: string;
	invoiceNo: string | null;
	at: string;
}

export interface InvoiceSummary {
	id: string;
	invoiceNo: string | null;
	orderNo: string | null;
	netTotalCents: number | null;
	issueDate: string;
	eDocumentType: string | null;
}

export interface OrderInvoiceRow {
	orderId: string;
	date: string;
	total: string;
	contactId: string | null;
	state: InvoiceState;
	invoice?: { id: string; invoiceNo: string | null; matchedBy: 'order_no' | 'amount' | 'manual'; eDocumentType: string | null };
	candidates?: number;
	error?: string;
}

/** "999.99" / 999.99 / "1.234,50" değil: Shopier ve Paraşüt nokta ondalıklı gönderiyor. */
export function toCents(v: unknown): number | null {
	const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
	return Number.isFinite(n) ? Math.round(n * 100) : null;
}

interface JsonApiInvoice {
	id: string;
	attributes?: Record<string, unknown>;
	relationships?: {
		active_e_document?: { data?: { id?: string; type?: string } | null };
		contact?: { data?: { id?: string | number; type?: string } | null };
	};
}

/**
 * Toplu listede en fazla bu kadar sayfa (25'lik) okunur: Workers Free'de istek
 * başına 50 dış alt istek var; Shopier sayfaları ve token için pay kalmalı.
 */
export const MAX_INVOICE_LIST_PAGES = 30;

export class InvoiceListShapeError extends Error {
	constructor() {
		super("Paraşüt fatura listesinde müşteri (contact) ilişkisi gelmedi; eşleştirme yapılamıyor");
		this.name = 'InvoiceListShapeError';
	}
}

export interface InvoiceIndex {
	/** contact ID → o müşterinin satış faturaları (en yeniden eskiye). */
	byContact: Map<string, InvoiceSummary[]>;
	/**
	 * Sayfa sınırına takıldıysa okunan en eski düzenleme tarihi; bu tarihten
	 * önceki siparişlerin faturası listede olmayabilir. Hepsi okunduysa null.
	 */
	truncatedBefore: string | null;
	requests: number;
}

function toSummary(inv: JsonApiInvoice): InvoiceSummary {
	const a = inv.attributes ?? {};
	const orderNo = typeof a.order_no === 'string' && a.order_no.trim() ? a.order_no.trim() : null;
	const invoiceNo = typeof a.invoice_no === 'string' && a.invoice_no.trim() ? a.invoice_no.trim() : null;
	return {
		id: String(inv.id),
		invoiceNo,
		orderNo,
		netTotalCents: toCents(a.net_total),
		issueDate: typeof a.issue_date === 'string' ? a.issue_date.slice(0, 10) : '',
		eDocumentType: inv.relationships?.active_e_document?.data?.type ?? null,
	};
}

/**
 * Satış faturalarını müşteri başına ayrı sorgu yerine toplu, en yeniden eskiye
 * okur ve müşteriye göre gruplar (Temel paket 10 istek/10 sn: müşteri başına
 * sorgu 22 müşteride ~20 sn sürüyordu). `oldestDate` (YYYY-MM-DD) öncesine
 * inen sayfadan sonra durur; eşleştirme zaten sipariş tarihinden önceki
 * faturaları tutarla eşleştirmez.
 */
export async function fetchInvoiceIndex(parasut: ParasutRequester, oldestDate: string): Promise<InvoiceIndex> {
	const byContact = new Map<string, InvoiceSummary[]>();
	let requests = 0;
	let seen = 0;
	let withContact = 0;
	for (let page = 1; ; page++) {
		const res = await parasut.request<{ data?: JsonApiInvoice[]; meta?: { total_pages?: number } }>('GET', '/sales_invoices', {
			query: {
				'filter[item_type]': 'invoice',
				include: 'active_e_document,contact',
				sort: '-issue_date',
				'page[size]': '25',
				'page[number]': String(page),
			},
		});
		requests++;
		const data = res.data ?? [];
		let oldestOnPage: string | null = null;
		for (const inv of data) {
			if (inv.attributes?.item_type !== undefined && inv.attributes.item_type !== 'invoice') continue;
			seen++;
			const summary = toSummary(inv);
			if (summary.issueDate && (oldestOnPage === null || summary.issueDate < oldestOnPage)) oldestOnPage = summary.issueDate;
			const contactId = inv.relationships?.contact?.data?.id;
			if (contactId === undefined || contactId === null || String(contactId) === '') continue;
			withContact++;
			const list = byContact.get(String(contactId)) ?? [];
			list.push(summary);
			byContact.set(String(contactId), list);
		}
		const totalPages = res.meta?.total_pages;
		const done = !totalPages || page >= totalPages || data.length === 0 || (oldestOnPage !== null && oldestOnPage < oldestDate);
		if (done) break;
		if (page >= MAX_INVOICE_LIST_PAGES) {
			if (seen > 0 && withContact === 0) throw new InvoiceListShapeError();
			return { byContact, truncatedBefore: oldestOnPage, requests };
		}
	}
	// Beklenmeyen yanıt şekli faturası olan siparişleri "faturası yok" göstermesin.
	if (seen > 0 && withContact === 0) throw new InvoiceListShapeError();
	return { byContact, truncatedBefore: null, requests };
}

export interface OrderForMatch {
	id: string;
	date: string; // YYYY-MM-DD (TR yerel)
	totalCents: number | null;
}

export type Match =
	| { kind: 'order_no'; invoice: InvoiceSummary }
	| { kind: 'amount'; invoice: InvoiceSummary }
	| { kind: 'ambiguous'; candidates: number }
	| { kind: 'none' };

/**
 * Aynı müşterinin siparişlerini aynı müşterinin faturalarıyla eşleştirir.
 * Bir fatura en fazla bir siparişe atanır. Tutar eşleşmesinde bir siparişin
 * tek adayı olmalı ve o aday başka bir siparişin adayı olmamalı.
 */
export function matchOrdersToInvoices(orders: OrderForMatch[], invoices: InvoiceSummary[]): Map<string, Match> {
	const result = new Map<string, Match>();
	const used = new Set<string>();

	for (const o of orders) {
		const byOrderNo = invoices.find((i) => i.orderNo === o.id && !used.has(i.id));
		if (byOrderNo) {
			result.set(o.id, { kind: 'order_no', invoice: byOrderNo });
			used.add(byOrderNo.id);
		}
	}

	const pending = orders.filter((o) => !result.has(o.id));
	const candidates = new Map<string, InvoiceSummary[]>();
	for (const o of pending) {
		candidates.set(
			o.id,
			o.totalCents === null
				? []
				: invoices.filter(
						(i) =>
							!used.has(i.id) &&
							i.orderNo === null && // başka bir sipariş no'su yazılı faturayı tutarla eşleştirme
							i.netTotalCents === o.totalCents &&
							i.issueDate !== '' &&
							i.issueDate >= o.date,
					),
		);
	}
	const usage = new Map<string, number>();
	for (const list of candidates.values()) for (const i of list) usage.set(i.id, (usage.get(i.id) ?? 0) + 1);

	for (const o of pending) {
		const list = candidates.get(o.id) ?? [];
		if (list.length === 0) result.set(o.id, { kind: 'none' });
		else if (list.length === 1 && usage.get(list[0].id) === 1) result.set(o.id, { kind: 'amount', invoice: list[0] });
		else result.set(o.id, { kind: 'ambiguous', candidates: list.length });
	}
	return result;
}

export interface InvoiceReportDeps {
	listOrders: () => Promise<unknown[]>;
	kv: KvLike;
	parasut: ParasutRequester;
}

/** Ödenmiş tüm Shopier siparişlerinin fatura durumu, en yeniden eskiye. */
export async function buildInvoiceReport(deps: InvoiceReportDeps, since?: string): Promise<OrderInvoiceRow[]> {
	const raw = await deps.listOrders();
	const orders: Array<OrderForMatch & { total: string; contactId: string | null }> = [];
	const rows: OrderInvoiceRow[] = [];
	// Elle işaretlenmiş faturalar başka bir siparişe tutarla eşleştirilmesin.
	const markedIds = new Set<string>();

	for (const r of raw) {
		const parsed = parseShopierOrder(r);
		if (!parsed.ok) {
			const id = String((r as { id?: unknown })?.id ?? '?');
			rows.push({ orderId: id, date: '', total: '', contactId: null, state: 'error', error: `Beklenmeyen sipariş şekli: ${parsed.error}` });
			continue;
		}
		const o = parsed.order;
		if (o.paymentStatus !== 'paid') continue;
		const date = o.dateCreated.slice(0, 10);
		if (since && date < since) continue;
		const raw = await deps.kv.get(orderKvKey(o.id));
		const record = raw ? (JSON.parse(raw) as Partial<OrderRecord> & { markedInvoice?: MarkedInvoice }) : null;
		const contactId = record?.contactId ?? null;
		if (record?.markedInvoice) {
			const m = record.markedInvoice;
			markedIds.add(m.id);
			rows.push({ orderId: o.id, date, total: o.totals.total, contactId, state: 'marked', invoice: { id: m.id, invoiceNo: m.invoiceNo, matchedBy: 'manual', eDocumentType: null } });
			continue;
		}
		orders.push({ id: o.id, date, totalCents: toCents(o.totals.total), total: o.totals.total, contactId });
	}

	const byContact = new Map<string, typeof orders>();
	for (const o of orders) {
		if (!o.contactId) {
			const inReview = (await deps.kv.get(reviewKvKey(o.id))) !== null;
			rows.push({ orderId: o.id, date: o.date, total: o.total, contactId: null, state: inReview ? 'contact_review' : 'no_contact' });
			continue;
		}
		const list = byContact.get(o.contactId) ?? [];
		list.push(o);
		byContact.set(o.contactId, list);
	}

	let index: InvoiceIndex | null = null;
	let indexError: string | null = null;
	if (byContact.size > 0) {
		const oldest = [...byContact.values()].flat().reduce((min, o) => (o.date < min ? o.date : min), '9999-12-31');
		try {
			index = await fetchInvoiceIndex(deps.parasut, oldest);
		} catch (err) {
			indexError = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
		}
	}

	for (const [contactId, contactOrders] of byContact) {
		contactOrders.sort((a, b) => a.date.localeCompare(b.date));
		if (!index) {
			for (const o of contactOrders) rows.push({ orderId: o.id, date: o.date, total: o.total, contactId, state: 'error', error: indexError ?? 'Fatura listesi okunamadı' });
			continue;
		}
		const truncated = index.truncatedBefore;
		const covered = truncated ? contactOrders.filter((o) => o.date >= truncated) : contactOrders;
		for (const o of contactOrders) {
			if (truncated && o.date < truncated) {
				rows.push({ orderId: o.id, date: o.date, total: o.total, contactId, state: 'error', error: "Paraşüt'teki fatura listesi çok uzun; daha yakın bir başlangıç tarihi seçin" });
			}
		}
		const invoices = index.byContact.get(contactId) ?? [];
		const matches = matchOrdersToInvoices(covered, invoices.filter((i) => !markedIds.has(i.id)));
		for (const o of covered) {
			const m = matches.get(o.id) ?? { kind: 'none' };
			const base = { orderId: o.id, date: o.date, total: o.total, contactId };
			if (m.kind === 'none') rows.push({ ...base, state: 'no_invoice' });
			else if (m.kind === 'ambiguous') rows.push({ ...base, state: 'ambiguous', candidates: m.candidates });
			else
				rows.push({
					...base,
					state: m.invoice.eDocumentType ? 'invoiced_formalized' : 'invoiced_draft',
					invoice: { id: m.invoice.id, invoiceNo: m.invoice.invoiceNo, matchedBy: m.kind, eDocumentType: m.invoice.eDocumentType },
				});
		}
	}

	return rows.sort((a, b) => b.date.localeCompare(a.date) || b.orderId.localeCompare(a.orderId));
}
