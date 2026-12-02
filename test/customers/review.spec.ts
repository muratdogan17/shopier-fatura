import { describe, expect, it, vi } from 'vitest';
import { decideReview, listPendingReviews } from '../../src/customers/review';
import type { ParasutRequester } from '../../src/customers/sync';
import { makeOrder, MemoryKv } from '../fixtures';

class ListableKv extends MemoryKv {
	async list({ prefix }: { prefix: string; cursor?: string }) {
		return { keys: [...this.map.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true as const, cacheStatus: null };
	}
}

const review = (orderId: string, orderDate: string, extra: object = {}) =>
	JSON.stringify({ orderId, orderDate, total: '250.00', candidates: [{ contactId: '61', email: 'empty', phone: 'same' }], at: 'x', ...extra });

describe('listPendingReviews', () => {
	it('bekleyenleri tarihe göre döner; müşterisi başka yoldan bağlanmışları siler', async () => {
		const kv = new ListableKv();
		await kv.put('review:2', review('2', '2026-11-20'));
		await kv.put('review:1', review('1', '2026-11-19'));
		await kv.put('review:3', review('3', '2026-11-18'));
		await kv.put('order:3', JSON.stringify({ contactId: 'C9' }));
		const list = await listPendingReviews(kv as unknown as Parameters<typeof listPendingReviews>[0]);
		expect(list.map((r) => r.orderId)).toEqual(['1', '2']);
		expect(kv.map.has('review:3')).toBe(false);
	});
});

describe('decideReview', () => {
	const orders = [makeOrder({ id: '1', dateCreated: '2026-11-19T10:00:00+0300' })];
	const parasut = (contactId = '900') => {
		const request = vi.fn(async (method: string, path: string) => {
			if (method === 'GET' && path === '/contacts') return { data: [] };
			if (method === 'POST' && path === '/contacts') return { data: { id: contactId } };
			throw new Error(`beklenmeyen ${method} ${path}`);
		});
		return { request, parasut: { request } as unknown as ParasutRequester };
	};

	it('bağla: adaylardan biri olmalı', async () => {
		const kv = new MemoryKv();
		await kv.put('review:1', review('1', '2026-11-19'));
		const p = parasut();
		const r = await decideReview('1', { kind: 'link', contactId: '99' }, { kv, parasut: p.parasut, listOrders: async () => orders });
		expect(r).toEqual({ ok: false, error: 'Seçilen müşteri bu siparişin adaylarından biri değil.' });
		expect(p.request).not.toHaveBeenCalled();
	});

	it('Shopier’den yalnızca siparişin gününü ister', async () => {
		const kv = new MemoryKv();
		await kv.put('review:1', review('1', '2026-11-19'));
		const days: string[] = [];
		await decideReview('1', { kind: 'link', contactId: '99' }, { kv, parasut: parasut().parasut, listOrders: async (d) => (days.push(d), orders) });
		expect(days).toEqual([]); // aday değilse Shopier'e hiç gidilmez
		await decideReview('1', { kind: 'create' }, { kv, parasut: parasut().parasut, listOrders: async (d) => (days.push(d), []) });
		expect(days).toEqual(['2026-11-19']);
	});

	it('bağla: seçilen müşteriye bağlar, POST atmaz', async () => {
		const kv = new MemoryKv();
		await kv.put('review:1', review('1', '2026-11-19'));
		const p = parasut();
		const r = await decideReview('1', { kind: 'link', contactId: '61' }, { kv, parasut: p.parasut, listOrders: async () => orders });
		expect(r).toEqual({ ok: true, outcome: { orderId: '1', action: 'linked', contactId: '61', via: 'review' } });
		expect(p.request.mock.calls.map((c) => c[0])).toEqual(['GET']);
		expect(JSON.parse(kv.map.get('order:1')!)).toMatchObject({ contactId: '61' });
		expect(kv.map.has('review:1')).toBe(false);
	});

	it('yeni oluştur: müşteri oluşturur', async () => {
		const kv = new MemoryKv();
		await kv.put('review:1', review('1', '2026-11-19'));
		const p = parasut('900');
		const r = await decideReview('1', { kind: 'create' }, { kv, parasut: p.parasut, listOrders: async () => orders });
		expect(r).toMatchObject({ ok: true, outcome: { action: 'created', contactId: '900' } });
		expect(p.request.mock.calls.map((c) => c[0])).toEqual(['GET', 'POST']);
	});

	it('bekleyen onay yoksa ya da sipariş Shopier’de yoksa hata', async () => {
		const kv = new MemoryKv();
		const p = parasut();
		expect(await decideReview('1', { kind: 'create' }, { kv, parasut: p.parasut, listOrders: async () => orders })).toMatchObject({ ok: false });
		await kv.put('review:5', review('5', '2026-11-19'));
		expect(await decideReview('5', { kind: 'create' }, { kv, parasut: p.parasut, listOrders: async () => orders })).toMatchObject({ ok: false });
		expect(p.request).not.toHaveBeenCalled();
	});
});
