import { parseRetryAfterMs } from '../parasut/client';
import type { FetchFn } from '../parasut/oauth';

/** 2026-11-24'te PAT ile HTTP 200 alınarak teyit edildi. */
export const SHOPIER_API_BASE = 'https://api.shopier.com/v1';

export class ShopierApiError extends Error {
	constructor(readonly status: number) {
		super(`Shopier API HTTP ${status}`);
		this.name = 'ShopierApiError';
	}
}

type Sleep = (ms: number) => Promise<void>;

export interface ShopierClientOptions {
	pat: string;
	fetch?: FetchFn;
	sleep?: Sleep;
	maxRetries?: number;
}

export interface OrdersPage {
	/** Ham siparişler; parseShopierOrder ile doğrulanmalı. */
	orders: unknown[];
	totalPages: number;
}

/**
 * Sipariş listesi tarih aralığı (TR yerel YYYY-MM-DD, iki uç dahil).
 * Shopier dokümanı (developer.shopier.com, "List all orders"): dateStart/dateEnd
 * verilmezse yalnızca SON 60 GÜN döner; varsayılan sıra en yeniden eskiye.
 */
export interface OrderDateRange {
	since: string;
	until?: string;
}

/** Bir listelemede okunacak en fazla sayfa (Workers Free: istek başına 50 alt istek; Paraşüt'e de pay kalmalı). */
export const MAX_ORDER_PAGES = 20;
export const ORDER_PAGE_SIZE = 50;

export interface OrderList {
	/** Aralıktaki ham siparişler (en yeniden eskiye). */
	orders: unknown[];
	/** Sayfa sınırına takıldı: aralığın en eski siparişleri eksik. */
	truncated: boolean;
}

const orderDay = (o: unknown): string | null => {
	const d = (o as { dateCreated?: unknown })?.dateCreated;
	return typeof d === 'string' && /^\d{4}-\d{2}-\d{2}/.test(d) ? d.slice(0, 10) : null;
};

/** Yalnızca okuma. PAT'in yazma izni yok, istemci de yazma isteği atmaz. */
export class ShopierClient {
	private readonly fetchFn: FetchFn;
	private readonly sleep: Sleep;
	private readonly maxRetries: number;

	constructor(private readonly opts: ShopierClientOptions) {
		this.fetchFn = opts.fetch ?? ((input, init) => fetch(input, init));
		this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
		this.maxRetries = opts.maxRetries ?? 2;
	}

	/** GET /orders (Shopier-Pagination-* header'ları ile sayfalı), en yeniden eskiye. */
	async listOrders(page: number, limit = ORDER_PAGE_SIZE, range?: OrderDateRange): Promise<OrdersPage> {
		const query: Record<string, string> = { page: String(page), limit: String(limit), sort: 'dateDesc' };
		if (range) {
			query.dateStart = `${range.since}T00:00:00+0300`;
			if (range.until) query.dateEnd = `${range.until}T23:59:59+0300`;
		}
		const url = `${SHOPIER_API_BASE}/orders?${new URLSearchParams(query)}`;
		const res = await this.get(url);
		const body = await res.json();
		if (!Array.isArray(body)) throw new ShopierApiError(res.status);
		const totalPages = Number(res.headers.get('Shopier-Pagination-Total-Pages'));
		return { orders: body, totalPages: Number.isFinite(totalPages) && totalPages > 0 ? totalPages : 1 };
	}

	/**
	 * GET /orders/{id}. Bu uç TEYİT EDİLMEDİ: şimdilik yalnızca webhook
	 * teşhisinde (Aşama 1) çalışıp çalışmadığını görmek için kullanılıyor.
	 */
	async getOrder(id: string): Promise<unknown> {
		if (!/^\d+$/.test(id)) throw new Error('Geçersiz sipariş ID');
		const res = await this.get(`${SHOPIER_API_BASE}/orders/${id}`);
		return res.json();
	}

	/**
	 * Aralıktaki siparişler, en fazla MAX_ORDER_PAGES sayfa. Shopier'in tarih
	 * filtresine ek olarak aralık dışı siparişler burada da süzülür; kaç tane
	 * süzüldüğü loglanır (filtrenin gerçekten uygulandığını teyit için).
	 * Loga yalnızca tarihler ve sayılar yazılır.
	 */
	async listOrdersInRange(range: OrderDateRange): Promise<OrderList> {
		const received: unknown[] = [];
		let total = 1;
		let pages = 0;
		for (let page = 1; page <= total && page <= MAX_ORDER_PAGES; page++) {
			const res = await this.listOrders(page, ORDER_PAGE_SIZE, range);
			received.push(...res.orders);
			total = res.totalPages;
			pages = page;
		}
		const orders = received.filter((o) => {
			const day = orderDay(o);
			// Tarihi okunamayan sipariş elenmez: parseShopierOrder hatayı gösterir.
			return day === null || (day >= range.since && (!range.until || day <= range.until));
		});
		const days = received.map(orderDay).filter((d): d is string => d !== null).sort();
		const truncated = total > MAX_ORDER_PAGES;
		console.log('shopier.orders.list', {
			since: range.since,
			until: range.until ?? null,
			pages,
			totalPages: total,
			received: received.length,
			outOfRange: received.length - orders.length,
			oldest: days[0] ?? null,
			newest: days[days.length - 1] ?? null,
			truncated,
		});
		return { orders, truncated };
	}

	private async get(url: string): Promise<Response> {
		for (let attempt = 0; ; attempt++) {
			const res = await this.fetchFn(url, {
				headers: { Authorization: `Bearer ${this.opts.pat}`, Accept: 'application/json' },
			});
			if (res.ok) return res;
			if (res.status === 429 && attempt < this.maxRetries) {
				await res.body?.cancel();
				await this.sleep(Math.min(parseRetryAfterMs(res.headers.get('Retry-After'), Date.now()) ?? 5_000, 15_000));
				continue;
			}
			await res.body?.cancel();
			throw new ShopierApiError(res.status);
		}
	}
}
