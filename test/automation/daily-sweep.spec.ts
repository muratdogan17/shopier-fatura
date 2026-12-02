import { describe, expect, it, vi } from 'vitest';
import { runDailySweep, SWEEP_MAX_ORDERS, trDateDaysAgo } from '../../src/automation/daily-sweep';
import type { ParasutRequester } from '../../src/customers/sync';
import { makeOrder, MemoryKv } from '../fixtures';

// 2026-11-25 09:00 TR
const NOW = new Date('2026-11-25T06:00:00Z');
const DEFAULTS = { taxNumber: '11111111111', city: 'İstanbul', district: 'Beyoğlu' };

function fakeParasut() {
	const contactPosts: unknown[] = [];
	const invoicePosts: unknown[] = [];
	const request = vi.fn(async (method: string, path: string, o: { query?: Record<string, string>; body?: unknown } = {}) => {
		if (method === 'GET' && path === '/contacts') return { data: [] };
		if (method === 'POST' && path === '/contacts') {
			contactPosts.push(o.body);
			return { data: { id: `C${contactPosts.length}` } };
		}
		if (method === 'GET' && path === '/sales_invoices') return { data: [] };
		if (method === 'GET' && path === '/products') return { data: [{ id: 'P1', attributes: { code: o.query!['filter[code]'] } }] };
		if (method === 'POST' && path === '/sales_invoices') {
			invoicePosts.push(o.body);
			return { data: { id: `inv-${invoicePosts.length}`, attributes: { net_total: '250.0' } } };
		}
		throw new Error(`beklenmeyen ${method} ${path}`);
	});
	return { request, contactPosts, invoicePosts, parasut: { request } as unknown as ParasutRequester };
}

const email = (n: number) => ({ email: `musteri${n}@example.com` });

describe('trDateDaysAgo', () => {
	it('TR yerel tarihi', () => {
		expect(trDateDaysAgo(NOW, 7)).toBe('2026-11-18');
		// 2026-11-24 22:30 UTC = 2026-11-25 01:30 TR
		expect(trDateDaysAgo(new Date('2026-11-24T22:30:00Z'), 0)).toBe('2026-11-25');
	});
});

describe('runDailySweep', () => {
	it('penceredeki faturası olmayan ödenmiş siparişe müşteri + taslak fatura; diğerlerine dokunmaz', async () => {
		const kv = new MemoryKv();
		await kv.put('order:3', JSON.stringify({ contactId: 'C9', invoiceId: 'inv-old' }));
		const orders = [
			makeOrder({ id: '1', dateCreated: '2026-11-10T10:00:00+0300' }, email(1)), // pencere dışı
			makeOrder({ id: '2', dateCreated: '2026-11-24T10:00:00+0300', paymentStatus: 'unpaid' }, email(2)), // ödenmemiş
			makeOrder({ id: '3', dateCreated: '2026-11-24T11:00:00+0300' }, email(3)), // faturası var
			makeOrder({ id: '4', dateCreated: '2026-11-24T12:00:00+0300' }, email(4)), // işlenecek
		];
		const p = fakeParasut();
		const asked: string[] = [];
		const s = await runDailySweep({ listOrders: async (since) => (asked.push(since), orders), kv, parasut: p.parasut, vatRate: 20, contactDefaults: DEFAULTS, now: () => NOW });
		expect(asked).toEqual(['2026-11-18']);

		expect(s).toMatchObject({ since: '2026-11-18', candidates: 1, deferred: 0 });
		expect(s.contacts).toEqual([{ orderId: '4', action: 'created' }]);
		expect(s.invoices).toEqual([{ orderId: '4', action: 'created', invoiceId: 'inv-1', totalMatches: true }]);
		expect(p.contactPosts).toHaveLength(1);
		expect(p.invoicePosts).toHaveLength(1);
		expect(JSON.parse(kv.map.get('order:4')!)).toMatchObject({ contactId: 'C1', invoiceId: 'inv-1' });
		// Resmileştirme uçlarına asla gidilmez.
		expect(p.request.mock.calls.map((c) => c[1]).join(' ')).not.toMatch(/e_archives|e_invoices|e_smms/);
	});

	it('ikinci çalıştırma aynı siparişe ikinci fatura açmaz', async () => {
		const kv = new MemoryKv();
		const orders = [makeOrder({ id: '4', dateCreated: '2026-11-24T12:00:00+0300' }, email(4))];
		const p = fakeParasut();
		const deps = { listOrders: async () => orders, kv, parasut: p.parasut, vatRate: 20, contactDefaults: DEFAULTS, now: () => NOW };
		await runDailySweep(deps);
		const second = await runDailySweep(deps);
		expect(second).toMatchObject({ candidates: 0, contacts: [], invoices: [] });
		expect(p.invoicePosts).toHaveLength(1);
		expect(p.contactPosts).toHaveLength(1);
	});

	it(`en fazla ${SWEEP_MAX_ORDERS} sipariş, eskiden yeniye; kalanlar sonraki güne`, async () => {
		const kv = new MemoryKv();
		const orders = Array.from({ length: SWEEP_MAX_ORDERS + 3 }, (_, i) =>
			makeOrder({ id: String(100 + i), dateCreated: `2026-11-2${i % 5}T1${i % 10}:00:00+0300` }, email(i)),
		);
		const p = fakeParasut();
		const s = await runDailySweep({ listOrders: async () => orders, kv, parasut: p.parasut, vatRate: 20, contactDefaults: DEFAULTS, now: () => NOW });
		expect(s.candidates).toBe(SWEEP_MAX_ORDERS + 3);
		expect(s.deferred).toBe(3);
		expect(p.invoicePosts).toHaveLength(SWEEP_MAX_ORDERS);
		const sorted = [...orders].sort((a, b) => a.dateCreated.localeCompare(b.dateCreated) || a.id.localeCompare(b.id));
		const done = new Set(s.invoices.map((i) => i.orderId));
		expect(sorted.slice(0, SWEEP_MAX_ORDERS).every((o) => done.has(o.id))).toBe(true);
	});

	it('indirimli sipariş: müşteri aktarılır, fatura atlanır ve özetlenir', async () => {
		const kv = new MemoryKv();
		const orders = [
			makeOrder({ id: '7', dateCreated: '2026-11-24T12:00:00+0300', totals: { subtotal: '250.00', discount: '10.00', shipping: '0.00', total: '240.00' } }, email(7)),
		];
		const p = fakeParasut();
		const s = await runDailySweep({ listOrders: async () => orders, kv, parasut: p.parasut, vatRate: 20, contactDefaults: DEFAULTS, now: () => NOW });
		expect(s.contacts).toEqual([{ orderId: '7', action: 'created' }]);
		expect(s.invoices).toEqual([{ orderId: '7', action: 'skipped', reason: 'has_discount' }]);
		expect(p.invoicePosts).toHaveLength(0);
	});

	it('özet kişisel veri içermez', async () => {
		const kv = new MemoryKv();
		const orders = [makeOrder({ id: '4', dateCreated: '2026-11-24T12:00:00+0300' }, email(4))];
		const s = await runDailySweep({ listOrders: async () => orders, kv, parasut: fakeParasut().parasut, vatRate: 20, contactDefaults: DEFAULTS, now: () => NOW });
		const logged = JSON.stringify(s);
		expect(logged).not.toMatch(/musteri4|Ayşe|Örnek|555/);
	});
});
