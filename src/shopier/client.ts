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

	/** GET /orders (Shopier-Pagination-* header'ları ile sayfalı). */
	async listOrders(page: number, limit = 50): Promise<OrdersPage> {
		const url = `${SHOPIER_API_BASE}/orders?${new URLSearchParams({ page: String(page), limit: String(limit) })}`;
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

	/** Tüm sayfalar (güvenlik sınırı: 20 sayfa). */
	async listAllOrders(limit = 50): Promise<unknown[]> {
		const all: unknown[] = [];
		for (let page = 1, total = 1; page <= total && page <= 20; page++) {
			const res = await this.listOrders(page, limit);
			all.push(...res.orders);
			total = res.totalPages;
		}
		return all;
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
