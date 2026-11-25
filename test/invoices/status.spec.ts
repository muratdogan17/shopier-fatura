import { describe, expect, it, vi } from 'vitest';
import { renderInvoicesPage } from '../../src/admin/pages';
import type { ParasutRequester } from '../../src/customers/sync';
import { buildInvoiceReport, fetchContactInvoices, matchOrdersToInvoices, toCents, type InvoiceSummary } from '../../src/invoices/status';
import { makeOrder, MemoryKv } from '../fixtures';

const inv = (id: string, o: Partial<InvoiceSummary> = {}): InvoiceSummary => ({
	id,
	invoiceNo: null,
	orderNo: null,
	netTotalCents: 25000,
	issueDate: '2026-11-20',
	eDocumentType: null,
	...o,
});

describe('toCents', () => {
	it.each([
		['250.00', 25000],
		['250', 25000],
		[250.1, 25010],
		['0.1', 10],
		['', null],
		['abc', null],
		[null, null],
	])('%j → %j', (v, expected) => expect(toCents(v)).toBe(expected));
});

describe('matchOrdersToInvoices', () => {
	const order = (id: string, date = '2026-11-18', totalCents: number | null = 25000) => ({ id, date, totalCents });

	it('Sipariş No eşleşmesi tutardan önce gelir', () => {
		const m = matchOrdersToInvoices([order('A')], [inv('1', { netTotalCents: 999 , orderNo: 'A' }), inv('2')]);
		expect(m.get('A')).toMatchObject({ kind: 'order_no', invoice: { id: '1' } });
	});

	it('tek aday: tutar ile eşleşir', () => {
		expect(matchOrdersToInvoices([order('A')], [inv('1')]).get('A')).toMatchObject({ kind: 'amount', invoice: { id: '1' } });
	});

	it('sipariş tarihinden önce düzenlenmiş fatura eşleşmez', () => {
		expect(matchOrdersToInvoices([order('A', '2026-11-21')], [inv('1', { issueDate: '2026-11-20' })]).get('A')).toEqual({ kind: 'none' });
	});

	it('aynı gün düzenlenmiş fatura eşleşir', () => {
		expect(matchOrdersToInvoices([order('A', '2026-11-20')], [inv('1', { issueDate: '2026-11-20' })]).get('A')?.kind).toBe('amount');
	});

	it('farklı tutar eşleşmez', () => {
		expect(matchOrdersToInvoices([order('A')], [inv('1', { netTotalCents: 24999 })]).get('A')).toEqual({ kind: 'none' });
	});

	it('başka bir Sipariş No yazılı fatura tutarla eşleşmez', () => {
		expect(matchOrdersToInvoices([order('A')], [inv('1', { orderNo: 'B' })]).get('A')).toEqual({ kind: 'none' });
	});

	it('aynı müşteri, aynı tutar, iki sipariş + tek fatura → ikisi de "kontrol et"', () => {
		const m = matchOrdersToInvoices([order('A', '2026-11-18'), order('B', '2026-11-19')], [inv('1', { issueDate: '2026-11-20' })]);
		expect(m.get('A')).toEqual({ kind: 'ambiguous', candidates: 1 });
		expect(m.get('B')).toEqual({ kind: 'ambiguous', candidates: 1 });
	});

	it('bir siparişe iki aday fatura → "kontrol et"', () => {
		expect(matchOrdersToInvoices([order('A')], [inv('1'), inv('2')]).get('A')).toEqual({ kind: 'ambiguous', candidates: 2 });
	});

	it('Sipariş No ile kullanılan fatura tutar eşleşmesinde tekrar kullanılmaz', () => {
		const m = matchOrdersToInvoices([order('A'), order('B')], [inv('1', { orderNo: 'A' })]);
		expect(m.get('A')?.kind).toBe('order_no');
		expect(m.get('B')).toEqual({ kind: 'none' });
	});
});

describe('fetchContactInvoices', () => {
	it('filtreler, e-belge türü ve sayfalama', async () => {
		const request = vi
			.fn()
			.mockResolvedValueOnce({
				data: [
					{
						id: '11',
						attributes: { item_type: 'invoice', invoice_no: 'ABC2026000000001', order_no: ' 900000001 ', net_total: '250.0', issue_date: '2026-11-20' },
						relationships: { active_e_document: { data: { id: '5', type: 'e_archives' } } },
					},
				],
				meta: { total_pages: 2 },
			})
			.mockResolvedValueOnce({
				data: [{ id: '12', attributes: { item_type: 'invoice', net_total: 100, issue_date: '2026-11-21' }, relationships: { active_e_document: { data: null } } }],
				meta: { total_pages: 2 },
			});
		const out = await fetchContactInvoices({ request } as unknown as ParasutRequester, '77');

		expect(request).toHaveBeenCalledTimes(2);
		const [method, path, opts] = request.mock.calls[0];
		expect([method, path]).toEqual(['GET', '/sales_invoices']);
		expect(opts.query).toMatchObject({ 'filter[contact_id]': '77', 'filter[item_type]': 'invoice', include: 'active_e_document', 'page[number]': '1' });
		expect(out).toEqual([
			{ id: '11', invoiceNo: 'ABC2026000000001', orderNo: '900000001', netTotalCents: 25000, issueDate: '2026-11-20', eDocumentType: 'e_archives' },
			{ id: '12', invoiceNo: null, orderNo: null, netTotalCents: 10000, issueDate: '2026-11-21', eDocumentType: null },
		]);
	});
});

describe('buildInvoiceReport', () => {
	function deps(invoicesByContact: Record<string, unknown[]>) {
		const kv = new MemoryKv();
		const request = vi.fn(async (_m: string, _p: string, opts: { query: Record<string, string> }) => ({
			data: invoicesByContact[opts.query['filter[contact_id]']] ?? [],
		}));
		return { kv, request, parasut: { request } as unknown as ParasutRequester };
	}

	it('durumları üretir: faturasız, resmileşmemiş, resmileşmiş, müşteri yok; ödenmemişleri atlar', async () => {
		const { kv, request, parasut } = deps({
			C1: [{ id: 'i1', attributes: { item_type: 'invoice', net_total: '250.00', issue_date: '2026-11-19' }, relationships: { active_e_document: { data: { id: 'e', type: 'e_archives' } } } }],
			C2: [{ id: 'i2', attributes: { item_type: 'invoice', order_no: '3', net_total: '1.00', issue_date: '2026-11-19' }, relationships: { active_e_document: { data: null } } }],
		});
		await kv.put('order:1', JSON.stringify({ contactId: 'C1' }));
		await kv.put('order:2', JSON.stringify({ contactId: 'C3' }));
		await kv.put('order:3', JSON.stringify({ contactId: 'C2' }));
		const orders = [
			makeOrder({ id: '1', dateCreated: '2026-11-18T10:00:00+0300' }),
			makeOrder({ id: '2', dateCreated: '2026-11-19T10:00:00+0300' }),
			makeOrder({ id: '3', dateCreated: '2026-11-19T11:00:00+0300' }),
			makeOrder({ id: '4', dateCreated: '2026-11-20T10:00:00+0300' }),
			makeOrder({ id: '5', dateCreated: '2026-11-20T10:00:00+0300', paymentStatus: 'pending' }),
		];
		const rows = await buildInvoiceReport({ listOrders: async () => orders, kv, parasut });

		expect(Object.fromEntries(rows.map((r) => [r.orderId, r.state]))).toEqual({
			'1': 'invoiced_formalized',
			'2': 'no_invoice',
			'3': 'invoiced_draft',
			'4': 'no_contact',
		});
		expect(rows.find((r) => r.orderId === '3')?.invoice?.matchedBy).toBe('order_no');
		// Müşteri başına bir istek; müşterisi olmayan sipariş için istek yok.
		expect(request).toHaveBeenCalledTimes(3);
	});

	it('since filtresi', async () => {
		const { kv, parasut } = deps({});
		const rows = await buildInvoiceReport(
			{ listOrders: async () => [makeOrder({ id: '1', dateCreated: '2026-11-17T23:00:00+0300' }), makeOrder({ id: '2', dateCreated: '2026-11-18T00:30:00+0300' })], kv, parasut },
			'2026-11-18',
		);
		expect(rows.map((r) => r.orderId)).toEqual(['2']);
	});

	it('Paraşüt hatası o müşterinin siparişlerinde HATA olarak görünür', async () => {
		const kv = new MemoryKv();
		await kv.put('order:1', JSON.stringify({ contactId: 'C1' }));
		const parasut = { request: vi.fn(async () => Promise.reject(new Error('boom'))) } as unknown as ParasutRequester;
		const rows = await buildInvoiceReport({ listOrders: async () => [makeOrder({ id: '1' })], kv, parasut });
		expect(rows[0]).toMatchObject({ state: 'error', error: 'Error: boom' });
	});
});

describe('renderInvoicesPage', () => {
	const rows = [
		{ orderId: '1', date: '2026-11-20', total: '250.00', contactId: 'C1', state: 'no_invoice' as const },
		{ orderId: '2', date: '2026-11-19', total: '99.90', contactId: 'C2', state: 'invoiced_draft' as const, invoice: { id: 'i2', invoiceNo: null, matchedBy: 'amount' as const, eDocumentType: null } },
		{ orderId: '3', date: '2026-11-18', total: '10.00', contactId: 'C3', state: 'invoiced_formalized' as const, invoice: { id: 'i3', invoiceNo: 'ABC1', matchedBy: 'order_no' as const, eDocumentType: 'e_archives' } },
	];

	it('varsayılan filtre: yalnızca faturası olmayanlar', () => {
		const page = renderInvoicesPage(rows, 'faturasiz', undefined);
		expect(page).toContain('Faturası yok');
		expect(page).toMatch(/<td[^>]*>1<\/td>/);
		expect(page).not.toMatch(/<td[^>]*>2<\/td>/);
		expect(page).toContain('aria-current="page"');
	});

	it('hepsi filtresi ve e-Arşiv etiketi', () => {
		const page = renderInvoicesPage(rows, 'hepsi', '2026-11-18');
		expect(page).toMatch(/<td[^>]*>3<\/td>/);
		expect(page).toContain('e-Arşiv');
		expect(page).toContain('since=2026-11-18');
	});
});
