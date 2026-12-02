import { describe, expect, it } from 'vitest';
import { MAX_ORDER_PAGES, ShopierClient } from '../../src/shopier/client';
import { fakeFetch, json } from '../helpers';

const order = (id: string, day: string) => ({ id, dateCreated: `${day}T10:00:00+0300` });
const page = (orders: unknown[], totalPages: number) => json(orders, 200, { 'Shopier-Pagination-Total-Pages': String(totalPages) });

describe('ShopierClient.listOrdersInRange', () => {
	it('tarih aralığını ve en yeniden eskiye sırayı gönderir; tüm sayfaları okur', async () => {
		const f = fakeFetch(page([order('3', '2026-11-30')], 2), page([order('2', '2026-11-20')], 2));
		const r = await new ShopierClient({ pat: 't', fetch: f.fn }).listOrdersInRange({ since: '2026-11-01', until: '2026-11-30' });
		expect(r).toEqual({ orders: [order('3', '2026-11-30'), order('2', '2026-11-20')], truncated: false });
		const q = new URL(f.calls[0].url).searchParams;
		expect(Object.fromEntries(q)).toEqual({ page: '1', limit: '50', sort: 'dateDesc', dateStart: '2026-11-01T00:00:00+0300', dateEnd: '2026-11-30T23:59:59+0300' });
		expect(f.calls[0].url).toContain('dateStart=2026-11-01T00%3A00%3A00%2B0300');
		expect(new URL(f.calls[1].url).searchParams.get('page')).toBe('2');
	});

	it('Shopier aralık dışı sipariş döndürürse süzer', async () => {
		const f = fakeFetch(page([order('4', '2026-12-01'), order('3', '2026-11-20'), order('1', '2026-10-01')], 1));
		const r = await new ShopierClient({ pat: 't', fetch: f.fn }).listOrdersInRange({ since: '2026-11-01', until: '2026-11-30' });
		expect(r.orders.map((o) => (o as { id: string }).id)).toEqual(['3']);
	});

	it('bitiş verilmezse dateEnd gönderilmez', async () => {
		const f = fakeFetch(page([], 1));
		await new ShopierClient({ pat: 't', fetch: f.fn }).listOrdersInRange({ since: '2026-11-01' });
		expect(new URL(f.calls[0].url).searchParams.has('dateEnd')).toBe(false);
	});

	it(`${MAX_ORDER_PAGES} sayfada durur ve eksik olduğunu bildirir`, async () => {
		const f = fakeFetch(...Array.from({ length: MAX_ORDER_PAGES }, () => page([order('1', '2026-11-20')], 25)));
		const r = await new ShopierClient({ pat: 't', fetch: f.fn }).listOrdersInRange({ since: '2026-01-01' });
		expect(f.calls).toHaveLength(MAX_ORDER_PAGES);
		expect(r.truncated).toBe(true);
	});
});
