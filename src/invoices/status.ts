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
	relationships?: { active_e_document?: { data?: { id?: string; type?: string } | null } };
}

const MAX_INVOICE_PAGES = 4;

/** Bir müşterinin satış faturaları (iade/teklif/iptal hariç), en yeniden eskiye. */
export async function fetchContactInvoices(parasut: ParasutRequester, contactId: string): Promise<InvoiceSummary[]> {
	const out: InvoiceSummary[] = [];
	for (let page = 1; page <= MAX_INVOICE_PAGES; page++) {
		const res = await parasut.request<{ data?: JsonApiInvoice[]; meta?: { total_pages?: number } }>('GET', '/sales_invoices', {
			query: {
				'filter[contact_id]': contactId,
				'filter[item_type]': 'invoice',
				include: 'active_e_document',
				sort: '-issue_date',
				'page[size]': '25',
				'page[number]': String(page),
			},
		});
		for (const inv of res.data ?? []) {
			const a = inv.attributes ?? {};
			if (a.item_type !== undefined && a.item_type !== 'invoice') continue;
			const orderNo = typeof a.order_no === 'string' && a.order_no.trim() ? a.order_no.trim() : null;
			const invoiceNo = typeof a.invoice_no === 'string' && a.invoice_no.trim() ? a.invoice_no.trim() : null;
			out.push({
				id: String(inv.id),
				invoiceNo,
				orderNo,
				netTotalCents: toCents(a.net_total),
				issueDate: typeof a.issue_date === 'string' ? a.issue_date.slice(0, 10) : '',
				eDocumentType: inv.relationships?.active_e_document?.data?.type ?? null,
			});
		}
		const totalPages = res.meta?.total_pages;
		if (!totalPages || page >= totalPages) break;
	}
	return out;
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

	for (const [contactId, contactOrders] of byContact) {
		contactOrders.sort((a, b) => a.date.localeCompare(b.date));
		let invoices: InvoiceSummary[];
		try {
			invoices = await fetchContactInvoices(deps.parasut, contactId);
		} catch (err) {
			const error = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
			for (const o of contactOrders) rows.push({ orderId: o.id, date: o.date, total: o.total, contactId, state: 'error', error });
			continue;
		}
		const matches = matchOrdersToInvoices(contactOrders, invoices.filter((i) => !markedIds.has(i.id)));
		for (const o of contactOrders) {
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
