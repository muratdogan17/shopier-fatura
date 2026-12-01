import { describe, expect, it, vi } from 'vitest';
import { parseBackfillParams, runBackfill } from '../../src/admin/backfill';
import { renderBackfillPage } from '../../src/admin/pages';
import type { ParasutRequester } from '../../src/customers/sync';
import { makeOrder, MemoryKv } from '../fixtures';

function fakeParasut() {
	let nextId = 100;
	const request = vi.fn(async (method: string) => {
		if (method === 'GET') return { data: [] };
		return { data: { id: String(nextId++) } };
	});
	return { request: request as unknown as ParasutRequester['request'], calls: request };
}

const orders = [
	makeOrder({ id: '3', dateCreated: '2026-11-20T09:00:00+0300' }, { email: 'c@x.com' }),
	makeOrder({ id: '1', dateCreated: '2026-11-17T23:59:00+0300' }, { email: 'a@x.com' }),
	makeOrder({ id: '2', dateCreated: '2026-11-18T00:01:00+0300' }, { email: 'b@x.com' }),
];

describe('parseBackfillParams', () => {
	it('geçerli', () => {
		expect(parseBackfillParams(new URLSearchParams('since=2026-11-18'), true)).toEqual({ since: '2026-11-18', limit: 15, dryRun: true });
	});
	it.each([['since=18.11.2026'], [''], ['since=2026-11-18&limit=0'], ['since=2026-11-18&limit=99'], ['since=2026-11-18&limit=abc']])(
		'%s → hata',
		(qs) => expect(parseBackfillParams(new URLSearchParams(qs), true)).toHaveProperty('error'),
	);
});

describe('runBackfill', () => {
	it('since tarihinden itibaren (TR yerel tarihi) eskiden yeniye işler', async () => {
		const parasut = fakeParasut();
		const res = await runBackfill({ since: '2026-11-18', limit: 15, dryRun: false }, { listOrders: async () => orders, kv: new MemoryKv(), parasut });
		expect(res.matched).toBe(2);
		expect(res.outcomes.map((o) => [o.orderId, o.action])).toEqual([
			['2', 'created'],
			['3', 'created'],
		]);
	});

	it('limit: fazlası sırada bekler; tekrar çalıştırınca kaldığı yerden devam eder', async () => {
		const kv = new MemoryKv();
		const parasut = fakeParasut();
		const deps = { listOrders: async () => orders, kv, parasut };

		const first = await runBackfill({ since: '2026-11-01', limit: 2, dryRun: false }, deps);
		expect(first.outcomes.map((o) => o.orderId)).toEqual(['1', '2']);
		expect(first.remaining).toBe(1);

		const second = await runBackfill({ since: '2026-11-01', limit: 2, dryRun: false }, deps);
		expect(second.outcomes.map((o) => [o.orderId, o.action])).toEqual([
			['1', 'already_done'],
			['2', 'already_done'],
			['3', 'created'],
		]);
		expect(second.remaining).toBe(0);
	});

	it('beklenmeyen sipariş şekli hata olarak raporlanır, Paraşüt’e istek atılmaz', async () => {
		const parasut = fakeParasut();
		const res = await runBackfill(
			{ since: '2026-11-18', limit: 15, dryRun: true },
			{ listOrders: async () => [{ id: '9', dateCreated: '2026-11-19T00:00:00+0300' }], kv: new MemoryKv(), parasut },
		);
		expect(res.outcomes[0]).toMatchObject({ orderId: '9', action: 'error' });
		expect(parasut.calls).not.toHaveBeenCalled();
	});
});

describe('renderBackfillPage', () => {
	it('kişisel veri içermez; deneme modunda gerçek çalıştırma butonu gösterir', async () => {
		const res = await runBackfill({ since: '2026-11-18', limit: 15, dryRun: true }, { listOrders: async () => orders, kv: new MemoryKv(), parasut: fakeParasut() });
		const page = renderBackfillPage(res);
		for (const pii of ['Ayşe', 'Örnek', 'x.com', '555', 'Kadıköy']) expect(page).not.toContain(pii);
		expect(page).toContain('<form method="POST" action="/admin/backfill"');
		expect(page).toContain('DENEME');
	});

	it('TailAdmin iskeleti ve gömülü CSS ile render edilir', async () => {
		const res = await runBackfill({ since: '2026-11-18', limit: 15, dryRun: true }, { listOrders: async () => orders, kv: new MemoryKv(), parasut: fakeParasut() });
		const page = renderBackfillPage(res);
		expect(page).toContain('<html lang="tr">');
		expect(page).toContain('--color-brand-500');
		expect(page).toContain('aria-current="page"');
		expect(page).toContain('Yeni müşteri oluşturulacak');
	});

	it('sipariş ID’leri HTML olarak kaçırılır', async () => {
		const page = renderBackfillPage({
			params: { since: '2026-11-18', limit: 15, dryRun: true },
			matched: 1,
			remaining: 0,
			outcomes: [{ orderId: '<script>x</script>', action: 'error', error: '<b>e</b>', date: '2026-11-19' }],
		});
		expect(page).not.toContain('<script>x</script>');
		expect(page).not.toContain('<b>e</b>');
	});

	it('hata varken gerçek çalıştırma butonu gösterilmez', async () => {
		const res = await runBackfill(
			{ since: '2026-11-18', limit: 15, dryRun: true },
			{ listOrders: async () => [{ id: '9', dateCreated: '2026-11-19' }], kv: new MemoryKv(), parasut: fakeParasut() },
		);
		expect(renderBackfillPage(res)).not.toContain('<form method="POST" action="/admin/backfill"');
	});
});
