// Shopier REST API (GET https://api.shopier.com/v1/orders) sipariş şekli.
// Kaynak: 2026-11-24'te 16 gerçek siparişin alan adı/tip özeti (değerler
// görülmeden). Tüm siparişlerde dolu gelen alanlar zorunlu, diğerleri opsiyonel.
// Tutarlar string ("999.99"), tarih "YYYY-MM-DDTHH:MM:SS+HHMM".

export interface ShopierContactInfo {
	firstName: string;
	lastName: string;
	email: string;
	phone: string;
	address: string;
	city?: string;
	district?: string;
	postcode?: string;
	state?: string;
	country: string;
	/** 16/16 siparişte dolu; içeriği teyit edilmedi (unvan mı, başka bir şey mi). */
	company: string;
	/** Gözlenen tüm siparişlerde boş. */
	nationalId?: string;
}

export interface ShopierLineItem {
	productId: string;
	title: string;
	type: string; // gözlenen: "digital"
	quantity: number;
	price: string;
	total: string;
	options?: unknown[];
	selection?: unknown[];
}

export interface ShopierTotals {
	subtotal: string;
	discount: string;
	shipping: string;
	total: string;
}

export interface ShopierOrder {
	id: string;
	dateCreated: string;
	status: string; // gözlenen: "fulfilled"
	paymentStatus: string; // gözlenen: "paid"
	paymentMethod: string; // gözlenen: "creditCard", "debitCard"
	currency: string; // gözlenen: "TRY"
	installments?: boolean;
	note?: string;
	lineItems: ShopierLineItem[];
	shippingInfo: ShopierContactInfo;
	/** Gözlenen tüm siparişlerde boş nesne. */
	billingInfo?: Partial<ShopierContactInfo>;
	totals: ShopierTotals;
	fulfillments?: unknown[];
	discounts?: unknown[];
	refunds?: unknown[];
	returns?: unknown[];
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Bu kodun dayandığı alanları doğrular. Şekil beklenmedikse sipariş işlenmez;
 * dönen hata yalnızca alan adlarını içerir.
 */
export function parseShopierOrder(raw: unknown): { ok: true; order: ShopierOrder } | { ok: false; error: string } {
	if (!isObj(raw)) return { ok: false, error: 'order is not an object' };
	if (typeof raw.id !== 'string' || !raw.id) return { ok: false, error: 'id missing' };
	if (typeof raw.dateCreated !== 'string') return { ok: false, error: 'dateCreated missing' };
	if (typeof raw.paymentStatus !== 'string') return { ok: false, error: 'paymentStatus missing' };
	if (!isObj(raw.shippingInfo)) return { ok: false, error: 'shippingInfo missing' };
	if (!Array.isArray(raw.lineItems)) return { ok: false, error: 'lineItems missing' };
	if (!isObj(raw.totals)) return { ok: false, error: 'totals missing' };
	if (raw.billingInfo !== undefined && !isObj(raw.billingInfo)) return { ok: false, error: 'billingInfo not an object' };
	return { ok: true, order: raw as unknown as ShopierOrder };
}
