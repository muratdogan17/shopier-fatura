import type { KvLike, ParasutRequester } from '../customers/sync';

/**
 * Shopier ürünü → Paraşüt ürünü eşlemesi (karar: 2026-11-24, "ürün başına, otomatik").
 * Paraşüt fatura satırında ürün/hizmet zorunlu.
 *
 * Anahtar: Paraşüt ürün kodu SHOPIER-<shopierProductId> (kargo: SHOPIER-KARGO).
 * Sıra: çalıştırma önbelleği → KV product:<kod> → Paraşüt'te filter[code] (tam eşleşme)
 * → yoksa oluştur (ad = Shopier ürün adı, KDV = VAT_RATE, stok takibi kapalı).
 * Deneme modunda oluşturulmaz.
 */

export const SHIPPING_PRODUCT_CODE = 'SHOPIER-KARGO';
export const productCode = (shopierProductId: string) => `SHOPIER-${shopierProductId}`;
export const productKvKey = (code: string) => `product:${code}`;

export interface ProductSpec {
	code: string;
	name: string;
	vatRate: number;
}

export type ProductResolution =
	| { status: 'found'; id: string; via: 'run' | 'kv' | 'search' }
	| { status: 'created'; id: string }
	| { status: 'would_create' };

export interface ProductContext {
	kv: KvLike;
	parasut: ParasutRequester;
	dryRun: boolean;
	/** Aynı çalıştırmada aynı ürün için tekrar arama/oluşturma yapılmasın. */
	runCache: Map<string, string>;
}

interface JsonApiProduct {
	id: string;
	attributes?: { code?: string | null };
}

async function searchByCode(parasut: ParasutRequester, code: string): Promise<string | null> {
	const res = await parasut.request<{ data?: JsonApiProduct[] }>('GET', '/products', {
		query: { 'filter[code]': code, 'page[size]': '25' },
	});
	// Filtre kısmi eşleşebilir (SHOPIER-1 → SHOPIER-12); yalnızca tam eşleşme.
	const match = (res.data ?? []).find((p) => (p.attributes?.code ?? '').trim() === code);
	return match ? String(match.id) : null;
}

export async function resolveProduct(spec: ProductSpec, ctx: ProductContext): Promise<ProductResolution> {
	const cached = ctx.runCache.get(spec.code);
	if (cached) return { status: 'found', id: cached, via: 'run' };

	const fromKv = await ctx.kv.get(productKvKey(spec.code));
	if (fromKv) {
		ctx.runCache.set(spec.code, fromKv);
		return { status: 'found', id: fromKv, via: 'kv' };
	}

	const found = await searchByCode(ctx.parasut, spec.code);
	if (found) {
		ctx.runCache.set(spec.code, found);
		if (!ctx.dryRun) await ctx.kv.put(productKvKey(spec.code), found);
		return { status: 'found', id: found, via: 'search' };
	}

	if (ctx.dryRun) return { status: 'would_create' };

	const created = await ctx.parasut.request<{ data: { id: string } }>('POST', '/products', {
		body: {
			data: {
				type: 'products',
				attributes: { name: spec.name.slice(0, 255), code: spec.code, vat_rate: spec.vatRate, inventory_tracking: false },
			},
		},
	});
	const id = String(created.data.id);
	ctx.runCache.set(spec.code, id);
	await ctx.kv.put(productKvKey(spec.code), id);
	return { status: 'created', id };
}
