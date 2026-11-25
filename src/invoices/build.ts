import type { ShopierOrder } from '../shopier/types';
import { productCode, SHIPPING_PRODUCT_CODE } from './products';
import { toCents } from './status';

/**
 * Faz 1b: Shopier siparişinden Paraşüt satış faturası (taslak) gövdesi.
 *
 * Kurallar (CLAUDE.md, kararlar 2026-11-24):
 * - Shopier tutarları KDV dahil; net birim fiyat = brüt / (1 + KDV/100).
 * - KDV oranı VAT_RATE ayarından; kargo satırı aynı oranı kullanır.
 * - Kargo ayrı satır. İndirimli siparişe fatura açılmaz (elle kesilir).
 * - Düzenleme tarihi = sipariş tarihi (TR yerel). Sipariş No = Shopier ID.
 * - external_reference_key = sipariş ID'sinden türetilen UUIDv5 (idempotency).
 * - Her satır bir Paraşüt ürününe bağlanır (Paraşüt: "Ürün/hizmet doldurulmalı").
 *
 * İki adım: computeInvoiceLines (doğrulama + satırlar, ağ yok) →
 * buildSalesInvoiceBody (ürün ID'leri çözüldükten sonra gövde).
 */

export type BuildSkipReason = 'has_discount' | 'unsupported_currency' | 'amounts_inconsistent' | 'no_lines';

export interface InvoiceLine {
	/** Paraşüt ürün kodu (SHOPIER-<id> ya da SHOPIER-KARGO). */
	productCode: string;
	/** Paraşüt ürünü yoksa oluşturulurken kullanılacak ad; satır açıklaması da bu. */
	description: string;
	quantity: number;
	grossUnit: string;
	netUnit: number;
	vatRate: number;
}

export type LinesResult = { ok: true; lines: InvoiceLine[]; expectedTotalCents: number } | { ok: false; reason: BuildSkipReason; detail: string };

export interface SalesInvoiceDetail {
	type: 'sales_invoice_details';
	attributes: { quantity: number; unit_price: number; vat_rate: number; description: string };
	relationships: { product: { data: { id: string; type: 'products' } } };
}

export interface SalesInvoiceBody {
	data: {
		type: 'sales_invoices';
		attributes: {
			item_type: 'invoice';
			description: string;
			issue_date: string;
			due_date: string;
			currency: 'TRL';
			order_no: string;
			order_date: string;
		};
		relationships: {
			contact: { data: { id: string; type: 'contacts' } };
			details: { data: SalesInvoiceDetail[] };
			external_reference_key: { data: { type: 'external_reference_keys'; attributes: { key: string } } };
		};
	};
}

/** Uygulamaya özel sabit ad alanı (rastgele üretildi; değiştirilirse idempotency kırılır). */
const SHOPIER_ORDER_NAMESPACE = '6f1d2c3a-8b4e-5f60-9a7b-2c3d4e5f6a7b';

function uuidBytes(uuid: string): Uint8Array {
	const hex = uuid.replace(/-/g, '');
	return new Uint8Array(hex.match(/../g)!.map((h) => parseInt(h, 16)));
}

/** RFC 4122 UUIDv5 (SHA-1, ad alanı + ad). Aynı sipariş → hep aynı anahtar. */
export async function orderReferenceKey(orderId: string): Promise<string> {
	const name = new TextEncoder().encode(`shopier-order:${orderId}`);
	const ns = uuidBytes(SHOPIER_ORDER_NAMESPACE);
	const input = new Uint8Array(ns.length + name.length);
	input.set(ns);
	input.set(name, ns.length);
	const hash = new Uint8Array(await crypto.subtle.digest('SHA-1', input)).slice(0, 16);
	hash[6] = (hash[6] & 0x0f) | 0x50;
	hash[8] = (hash[8] & 0x3f) | 0x80;
	const hex = [...hash].map((b) => b.toString(16).padStart(2, '0')).join('');
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** KDV dahil kuruş → KDV hariç birim fiyat (6 ondalık; Paraşüt'ün yuvarlaması ilk faturayla görülecek). */
export function netFromGross(grossCents: number, vatRate: number): number {
	return Math.round((grossCents / 100 / (1 + vatRate / 100)) * 1e6) / 1e6;
}

export function parseVatRate(raw: string | undefined): number | null {
	if (raw === undefined || !/^\d{1,2}(\.\d+)?$/.test(raw.trim())) return null;
	const n = Number(raw);
	return n >= 0 && n < 100 ? n : null;
}

export function computeInvoiceLines(order: ShopierOrder, vatRate: number): LinesResult {
	if (order.currency !== 'TRY') return { ok: false, reason: 'unsupported_currency', detail: `para birimi ${order.currency}` };

	const discount = toCents(order.totals.discount);
	const shipping = toCents(order.totals.shipping);
	const subtotal = toCents(order.totals.subtotal);
	const total = toCents(order.totals.total);
	if (discount === null || shipping === null || subtotal === null || total === null) {
		return { ok: false, reason: 'amounts_inconsistent', detail: 'tutar okunamadı' };
	}
	if (discount !== 0) return { ok: false, reason: 'has_discount', detail: 'indirimli sipariş' };
	if (!order.lineItems.length) return { ok: false, reason: 'no_lines', detail: 'ürün satırı yok' };

	const lines: InvoiceLine[] = [];
	let linesSum = 0;
	for (const [i, li] of order.lineItems.entries()) {
		const price = toCents(li.price);
		const lineTotal = toCents(li.total);
		if (price === null || lineTotal === null || !Number.isInteger(li.quantity) || li.quantity <= 0 || price * li.quantity !== lineTotal) {
			return { ok: false, reason: 'amounts_inconsistent', detail: `satır ${i + 1}: fiyat × adet ≠ satır toplamı` };
		}
		if (!li.productId?.trim()) return { ok: false, reason: 'amounts_inconsistent', detail: `satır ${i + 1}: Shopier ürün ID'si yok` };
		linesSum += lineTotal;
		lines.push({
			productCode: productCode(li.productId.trim()),
			description: (li.title?.trim() || `Shopier ürünü ${li.productId}`).slice(0, 255),
			quantity: li.quantity,
			grossUnit: li.price,
			netUnit: netFromGross(price, vatRate),
			vatRate,
		});
	}

	if (linesSum !== subtotal || subtotal - discount + shipping !== total) {
		return { ok: false, reason: 'amounts_inconsistent', detail: 'satırlar + kargo sipariş toplamını tutmuyor' };
	}

	if (shipping > 0) {
		lines.push({ productCode: SHIPPING_PRODUCT_CODE, description: 'Kargo', quantity: 1, grossUnit: order.totals.shipping, netUnit: netFromGross(shipping, vatRate), vatRate });
	}

	return { ok: true, lines, expectedTotalCents: total };
}

/** productIds: ürün kodu → Paraşüt ürün ID'si (her satır için dolu olmalı). */
export async function buildSalesInvoiceBody(
	order: ShopierOrder,
	contactId: string,
	lines: InvoiceLine[],
	productIds: Map<string, string>,
): Promise<SalesInvoiceBody> {
	const date = order.dateCreated.slice(0, 10);
	return {
		data: {
			type: 'sales_invoices',
			attributes: {
				item_type: 'invoice',
				description: `Shopier sipariş ${order.id}`,
				issue_date: date,
				due_date: date,
				currency: 'TRL',
				order_no: order.id,
				order_date: date,
			},
			relationships: {
				contact: { data: { id: contactId, type: 'contacts' } },
				details: {
					data: lines.map((l) => {
						const id = productIds.get(l.productCode);
						if (!id) throw new Error(`Paraşüt ürünü çözülmedi: ${l.productCode}`);
						return {
							type: 'sales_invoice_details' as const,
							attributes: { quantity: l.quantity, unit_price: l.netUnit, vat_rate: l.vatRate, description: l.description },
							relationships: { product: { data: { id, type: 'products' as const } } },
						};
					}),
				},
				external_reference_key: { data: { type: 'external_reference_keys', attributes: { key: await orderReferenceKey(order.id) } } },
			},
		},
	};
}
