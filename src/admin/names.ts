/**
 * Panelde gösterilecek ad soyadlar (karar 2026-12-01). Sayfa açılırken Shopier
 * siparişlerinden canlı çıkarılır; KV'ye yazılmaz, loglanmaz ve iş
 * modüllerinin sonuçlarına (loglanan outcome'lar) girmez. Yalnızca ad soyad:
 * e-posta, telefon, adres, TCKN panelde gösterilmez.
 */
import { pickContactInfo } from '../customers/normalize';
import { parseShopierOrder } from '../shopier/types';

/** Sipariş ID'si ya da Paraşüt contact ID'si → ad soyad. */
export type NameMap = ReadonlyMap<string, string>;

export const displayName = (raw: string | null | undefined): string | null => {
	const s = (raw ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
	return s ? s : null;
};

/** Sipariş ID'si → siparişteki ad soyad (billing doluysa billing, değilse shipping). */
export function orderNames(rawOrders: unknown[]): Map<string, string> {
	const out = new Map<string, string>();
	for (const raw of rawOrders) {
		const parsed = parseShopierOrder(raw);
		if (!parsed.ok) continue;
		const info = pickContactInfo(parsed.order);
		const name = displayName(`${info.firstName ?? ''} ${info.lastName ?? ''}`);
		if (name) out.set(parsed.order.id, name);
	}
	return out;
}
