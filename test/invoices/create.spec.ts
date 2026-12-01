import { describe, expect, it, vi } from 'vitest';
import { renderDraftInvoicesPage } from '../../src/admin/pages';
import type { ParasutRequester } from '../../src/customers/sync';
import { buildSalesInvoiceBody, computeInvoiceLines, netFromGross, orderReferenceKey, parseVatRate } from '../../src/invoices/build';
import { createDraftInvoices } from '../../src/invoices/create';
import { resolveProduct } from '../../src/invoices/products';
import { ParasutApiError } from '../../src/parasut/client';
import { makeOrder, MemoryKv } from '../fixtures';

const twoLines = makeOrder({
	id: '900000001',
	dateCreated: '2026-11-18T22:15:00+0300',
	lineItems: [
		{ productId: '11', title: 'Dijital Ürün A', type: 'digital', quantity: 2, price: '120.00', total: '240.00' },
		{ productId: '22', title: 'Dijital Ürün B', type: 'digital', quantity: 1, price: '59.90', total: '59.90' },
	],
	totals: { subtotal: '299.90', discount: '0.00', shipping: '0.00', total: '299.90' },
});

describe('parseVatRate / netFromGross', () => {
	it.each([
		['20', 20],
		['10', 10],
		['0', 0],
		['1.5', 1.5],
		['abc', null],
		['', null],
		['100', null],
		[undefined, null],
	])('%j → %j', (raw, expected) => expect(parseVatRate(raw)).toBe(expected));

	it('KDV dahil → hariç', () => {
		expect(netFromGross(12000, 20)).toBe(100);
		expect(netFromGross(5990, 20)).toBeCloseTo(49.916667, 6);
		expect(netFromGross(1000, 0)).toBe(10);
	});
});

describe('orderReferenceKey', () => {
	it('geçerli UUIDv5, sipariş başına sabit, siparişler arasında farklı', async () => {
		const a1 = await orderReferenceKey('900000001');
		const a2 = await orderReferenceKey('900000001');
		const b = await orderReferenceKey('900000002');
		expect(a1).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
		expect(a1).toBe(a2);
		expect(a1).not.toBe(b);
	});
});

describe('computeInvoiceLines', () => {
	it('satırlar: ürün kodu, ad, net fiyat', () => {
		const r = computeInvoiceLines(twoLines, 20);
		if (!r.ok) throw new Error(r.detail);
		expect(r.expectedTotalCents).toBe(29990);
		expect(r.lines).toEqual([
			{ productCode: 'SHOPIER-11', description: 'Dijital Ürün A', quantity: 2, grossUnit: '120.00', netUnit: 100, vatRate: 20 },
			{ productCode: 'SHOPIER-22', description: 'Dijital Ürün B', quantity: 1, grossUnit: '59.90', netUnit: netFromGross(5990, 20), vatRate: 20 },
		]);
	});

	it('kargo ayrı satır, SHOPIER-KARGO, aynı KDV oranı', () => {
		const r = computeInvoiceLines(makeOrder({ totals: { subtotal: '250.00', discount: '0.00', shipping: '30.00', total: '280.00' } }), 20);
		if (!r.ok) throw new Error(r.detail);
		expect(r.lines.at(-1)).toEqual({ productCode: 'SHOPIER-KARGO', description: 'Kargo', quantity: 1, grossUnit: '30.00', netUnit: 25, vatRate: 20 });
	});

	it('kargo 0 ise kargo satırı yok', () => {
		const r = computeInvoiceLines(makeOrder(), 20);
		expect(r.ok && r.lines).toHaveLength(1);
	});

	it.each([
		['indirim', makeOrder({ totals: { subtotal: '250.00', discount: '25.00', shipping: '0.00', total: '225.00' } }), 'has_discount'],
		['TL dışı', makeOrder({ currency: 'USD' }), 'unsupported_currency'],
		['satır toplamı tutmuyor', makeOrder({ lineItems: [{ productId: '1', title: 'X', type: 'digital', quantity: 2, price: '100.00', total: '150.00' }] }), 'amounts_inconsistent'],
		['genel toplam tutmuyor', makeOrder({ totals: { subtotal: '250.00', discount: '0.00', shipping: '0.00', total: '260.00' } }), 'amounts_inconsistent'],
		['ürün ID yok', makeOrder({ lineItems: [{ productId: '', title: 'X', type: 'digital', quantity: 1, price: '250.00', total: '250.00' }] }), 'amounts_inconsistent'],
		['satır yok', makeOrder({ lineItems: [], totals: { subtotal: '0.00', discount: '0.00', shipping: '0.00', total: '0.00' } }), 'no_lines'],
	])('%s → atlanır (%s)', (_n, order, reason) => {
		expect(computeInvoiceLines(order, 20)).toMatchObject({ ok: false, reason });
	});
});

describe('buildSalesInvoiceBody', () => {
	it('taslak gövdesi: tarih, sipariş no, müşteri, ürün ilişkili satırlar, idempotency anahtarı', async () => {
		const r = computeInvoiceLines(twoLines, 20);
		if (!r.ok) throw new Error(r.detail);
		const body = await buildSalesInvoiceBody(twoLines, '5000001', r.lines, new Map([['SHOPIER-11', 'p11'], ['SHOPIER-22', 'p22']]));
		expect(body.data.type).toBe('sales_invoices');
		expect(body.data.attributes).toEqual({
			item_type: 'invoice',
			description: 'Shopier sipariş 900000001',
			issue_date: '2026-11-18',
			due_date: '2026-11-18',
			currency: 'TRL',
			order_no: '900000001',
			order_date: '2026-11-18',
		});
		expect(body.data.relationships.contact.data).toEqual({ id: '5000001', type: 'contacts' });
		expect(body.data.relationships.details.data).toEqual([
			{ type: 'sales_invoice_details', attributes: { quantity: 2, unit_price: 100, vat_rate: 20, description: 'Dijital Ürün A' }, relationships: { product: { data: { id: 'p11', type: 'products' } } } },
			{ type: 'sales_invoice_details', attributes: { quantity: 1, unit_price: netFromGross(5990, 20), vat_rate: 20, description: 'Dijital Ürün B' }, relationships: { product: { data: { id: 'p22', type: 'products' } } } },
		]);
		expect(body.data.relationships.external_reference_key.data.attributes.key).toBe(await orderReferenceKey('900000001'));
		expect(JSON.stringify(body)).not.toMatch(/e_archive|e_invoice/);
	});

	it('ürün ID’si çözülmemiş satır varsa gövde kurulmaz', async () => {
		const r = computeInvoiceLines(twoLines, 20);
		if (!r.ok) throw new Error(r.detail);
		await expect(buildSalesInvoiceBody(twoLines, 'C', r.lines, new Map([['SHOPIER-11', 'p11']]))).rejects.toThrow('SHOPIER-22');
	});
});

describe('resolveProduct', () => {
	const spec = { code: 'SHOPIER-11', name: 'Dijital Ürün A', vatRate: 20 };
	function ctx(responses: { search?: unknown[]; createId?: string }, dryRun = false) {
		const kv = new MemoryKv();
		const request = vi.fn(async (method: string, path: string, _o: unknown) => {
			if (method === 'GET' && path === '/products') return { data: responses.search ?? [] };
			if (method === 'POST' && path === '/products') return { data: { id: responses.createId ?? 'new' } };
			throw new Error(`beklenmeyen ${method} ${path}`);
		});
		return { kv, request, c: { kv, parasut: { request } as unknown as ParasutRequester, dryRun, runCache: new Map<string, string>() } };
	}

	it('KV eşlemesi varsa Paraşüt’e istek atmaz', async () => {
		const { kv, request, c } = ctx({});
		await kv.put('product:SHOPIER-11', 'p1');
		expect(await resolveProduct(spec, c)).toEqual({ status: 'found', id: 'p1', via: 'kv' });
		expect(request).not.toHaveBeenCalled();
	});

	it('Paraşüt’te kodla bulur (kısmi eşleşmeyi eler), KV’ye yazar', async () => {
		const { kv, request, c } = ctx({ search: [{ id: '9', attributes: { code: 'SHOPIER-111' } }, { id: '7', attributes: { code: 'SHOPIER-11' } }] });
		expect(await resolveProduct(spec, c)).toEqual({ status: 'found', id: '7', via: 'search' });
		expect(request.mock.calls[0][2]).toMatchObject({ query: { 'filter[code]': 'SHOPIER-11' } });
		expect(kv.map.get('product:SHOPIER-11')).toBe('7');
	});

	it('yoksa oluşturur: ad, kod, KDV, stok takibi kapalı', async () => {
		const { kv, request, c } = ctx({ search: [{ id: '9', attributes: { code: 'SHOPIER-111' } }], createId: '55' });
		expect(await resolveProduct(spec, c)).toEqual({ status: 'created', id: '55' });
		expect(request.mock.calls[1][2]).toEqual({
			body: { data: { type: 'products', attributes: { name: 'Dijital Ürün A', code: 'SHOPIER-11', vat_rate: 20, inventory_tracking: false } } },
		});
		expect(kv.map.get('product:SHOPIER-11')).toBe('55');
	});

	it('deneme modunda oluşturmaz ve KV’ye yazmaz', async () => {
		const { kv, request, c } = ctx({}, true);
		expect(await resolveProduct(spec, c)).toEqual({ status: 'would_create' });
		expect(request.mock.calls.map((x) => x[0])).toEqual(['GET']);
		expect(kv.puts).toHaveLength(0);
	});

	it('aynı çalıştırmada ikinci kez sorulunca istek atmaz', async () => {
		const { request, c } = ctx({ createId: '55' });
		await resolveProduct(spec, c);
		expect(await resolveProduct(spec, c)).toEqual({ status: 'found', id: '55', via: 'run' });
		expect(request).toHaveBeenCalledTimes(2);
	});
});

describe('createDraftInvoices', () => {
	function setup(opts: { invoicesByContact?: Record<string, unknown[]>; post?: (body: unknown) => unknown; products?: Record<string, string> } = {}) {
		const kv = new MemoryKv();
		const posts: unknown[] = [];
		const productPosts: unknown[] = [];
		const request = vi.fn(async (method: string, path: string, o: { query?: Record<string, string>; body?: unknown }) => {
			if (method === 'GET' && path === '/sales_invoices') {
				const data = Object.entries(opts.invoicesByContact ?? {}).flatMap(([contact, list]) =>
					(list as Array<{ relationships?: Record<string, unknown> }>).map((i) => ({ ...i, relationships: { ...i.relationships, contact: { data: { id: contact, type: 'contacts' } } } })),
				);
				return { data, meta: { total_pages: 1 } };
			}
			if (method === 'GET' && path === '/products') {
				const code = o.query!['filter[code]'];
				const id = opts.products?.[code];
				return { data: id ? [{ id, attributes: { code } }] : [] };
			}
			if (method === 'POST' && path === '/products') {
				productPosts.push(o.body);
				return { data: { id: `prod-${productPosts.length}` } };
			}
			if (method === 'POST' && path === '/sales_invoices') {
				posts.push(o.body);
				return opts.post ? opts.post(o.body) : { data: { id: `inv-${posts.length}`, attributes: { net_total: '250.0' } } };
			}
			throw new Error(`beklenmeyen ${method} ${path}`);
		});
		return { kv, posts, productPosts, request, parasut: { request } as unknown as ParasutRequester };
	}

	const orders = [
		makeOrder({ id: '1', dateCreated: '2026-11-18T10:00:00+0300' }),
		makeOrder({ id: '2', dateCreated: '2026-11-19T10:00:00+0300' }),
		makeOrder({ id: '3', dateCreated: '2026-11-20T10:00:00+0300', totals: { subtotal: '250.00', discount: '10.00', shipping: '0.00', total: '240.00' } }),
		makeOrder({ id: '4', dateCreated: '2026-11-21T10:00:00+0300' }),
	];

	async function seed(kv: MemoryKv) {
		await kv.put('order:1', JSON.stringify({ contactId: 'C1' }));
		await kv.put('order:2', JSON.stringify({ contactId: 'C2' }));
		await kv.put('order:3', JSON.stringify({ contactId: 'C3' }));
		// 4: müşteri aktarılmamış
	}

	it('önizleme: faturası olanı ve müşterisi olmayanı oluşturmaz, indirimliyi atlar; ürün ya da fatura POST’u atmaz', async () => {
		const s = setup({
			invoicesByContact: {
				C2: [{ id: 'm1', attributes: { item_type: 'invoice', order_no: '2', net_total: '250.0', issue_date: '2026-11-19' }, relationships: { active_e_document: { data: null } } }],
			},
		});
		await seed(s.kv);
		const res = await createDraftInvoices({ rawOrders: orders, kv: s.kv, parasut: s.parasut, vatRate: 20 }, { apply: false });

		expect(res.alreadyInvoiced).toBe(1);
		expect(res.outcomes.map((o) => [o.orderId, o.action, 'reason' in o ? o.reason : ''])).toEqual([
			['1', 'will_create', ''],
			['3', 'skipped', 'has_discount'],
			['4', 'skipped', 'no_contact'],
		]);
		const preview = res.outcomes[0];
		expect(preview.action === 'will_create' && preview.lines[0].product).toEqual({ status: 'would_create' });
		expect(s.posts).toHaveLength(0);
		expect(s.productPosts).toHaveLength(0);
	});

	it('önizleme: Paraşüt’te var olan ürün gösterilir', async () => {
		const s = setup({ products: { 'SHOPIER-12345678': 'p-var' } });
		await seed(s.kv);
		const res = await createDraftInvoices({ rawOrders: [orders[0]], kv: s.kv, parasut: s.parasut, vatRate: 20 }, { apply: false });
		const o = res.outcomes[0];
		expect(o.action === 'will_create' && o.lines[0].product).toEqual({ status: 'found', id: 'p-var' });
	});

	it('only: eksik ürünü oluşturur, faturayı ürün ilişkisiyle gönderir, KV’ye yazar', async () => {
		const s = setup();
		await seed(s.kv);
		const res = await createDraftInvoices(
			{ rawOrders: orders, kv: s.kv, parasut: s.parasut, vatRate: 20, now: () => new Date('2026-11-24T20:00:00Z') },
			{ apply: true, only: '2' },
		);

		expect(s.productPosts).toHaveLength(1);
		expect(s.posts).toHaveLength(1);
		const detail = (s.posts[0] as { data: { relationships: { details: { data: Array<{ relationships: unknown }> } } } }).data.relationships.details.data[0];
		expect(detail.relationships).toEqual({ product: { data: { id: 'prod-1', type: 'products' } } });
		expect(res.outcomes.find((o) => o.orderId === '2')).toMatchObject({ action: 'created', invoiceId: 'inv-1', totalMatches: true, productsCreated: ['SHOPIER-12345678'] });
		expect(res.outcomes.find((o) => o.orderId === '1')).toMatchObject({ action: 'not_selected' });
		expect(JSON.parse(s.kv.map.get('order:2')!)).toEqual({ contactId: 'C2', invoiceId: 'inv-1', invoiceAt: '2026-11-24T20:00:00.000Z', invoiceTotalMatches: true });
		expect(s.kv.map.get('product:SHOPIER-12345678')).toBe('prod-1');
	});

	it('aynı ürünü kullanan iki sipariş: ürün bir kez oluşturulur', async () => {
		const s = setup();
		await seed(s.kv);
		await createDraftInvoices({ rawOrders: orders, kv: s.kv, parasut: s.parasut, vatRate: 20 }, { apply: true });
		expect(s.productPosts).toHaveLength(1);
		expect(s.posts).toHaveLength(2);
	});

	it('Paraşüt toplamı farklıysa işaretlenir', async () => {
		const s = setup({ post: () => ({ data: { id: 'inv-x', attributes: { net_total: '249.99' } } }) });
		await seed(s.kv);
		const res = await createDraftInvoices({ rawOrders: orders, kv: s.kv, parasut: s.parasut, vatRate: 20 }, { apply: true, only: '1' });
		expect(res.outcomes.find((o) => o.orderId === '1')).toMatchObject({ action: 'created', totalMatches: false, parasutTotal: '249.99' });
	});

	it('KV’de fatura ID’si varsa tekrar oluşturmaz', async () => {
		const s = setup();
		await seed(s.kv);
		await s.kv.put('order:1', JSON.stringify({ contactId: 'C1', invoiceId: 'eski' }));
		const res = await createDraftInvoices({ rawOrders: orders, kv: s.kv, parasut: s.parasut, vatRate: 20 }, { apply: true, only: '1' });
		expect(res.outcomes.find((o) => o.orderId === '1')).toMatchObject({ action: 'already_exists', invoiceId: 'eski' });
		expect(s.posts).toHaveLength(0);
	});

	it('Paraşüt external_reference_key tekrarını reddederse mevcut fatura kaydedilir', async () => {
		const s = setup({
			post: () => {
				throw new ParasutApiError(422, [{ title: 'Bu key ile daha önce bir fatura oluşturulmuş.' }], '9001');
			},
		});
		await seed(s.kv);
		const res = await createDraftInvoices({ rawOrders: orders, kv: s.kv, parasut: s.parasut, vatRate: 20 }, { apply: true, only: '1' });
		expect(res.outcomes.find((o) => o.orderId === '1')).toMatchObject({ action: 'already_exists', invoiceId: '9001' });
		expect(JSON.parse(s.kv.map.get('order:1')!).invoiceId).toBe('9001');
	});

	it('aynı sipariş iki kez çalıştırılınca ikinci fatura açılmaz', async () => {
		const s = setup();
		await seed(s.kv);
		const deps = { rawOrders: orders, kv: s.kv, parasut: s.parasut, vatRate: 20 };
		await createDraftInvoices(deps, { apply: true, only: '1' });
		const second = await createDraftInvoices(deps, { apply: true, only: '1' });
		expect(s.posts).toHaveLength(1);
		expect(second.outcomes.find((o) => o.orderId === '1')).toMatchObject({ action: 'already_exists' });
	});

	it('fatura reddedilirse HATA; KV’ye fatura yazılmaz, oluşturulan ürün eşlemesi kalır', async () => {
		const s = setup({
			post: () => {
				throw new ParasutApiError(422, [{ detail: 'Ürün/hizmet doldurulmalı' }]);
			},
		});
		await seed(s.kv);
		const res = await createDraftInvoices({ rawOrders: orders, kv: s.kv, parasut: s.parasut, vatRate: 20 }, { apply: true, only: '1' });
		expect(res.outcomes.find((o) => o.orderId === '1')).toMatchObject({ action: 'error', error: 'ParasutApiError: Paraşüt API HTTP 422: Ürün/hizmet doldurulmalı' });
		expect(JSON.parse(s.kv.map.get('order:1')!).invoiceId).toBeUndefined();
		expect(s.kv.map.get('product:SHOPIER-12345678')).toBe('prod-1');
	});

	it('ürün oluşturma başarısızsa fatura gönderilmez', async () => {
		const s = setup();
		s.request.mockImplementation(async (method: string, path: string, o: { query?: Record<string, string> }) => {
			if (method === 'GET' && path === '/sales_invoices') return { data: [] };
			if (method === 'GET' && path === '/products') return { data: [] };
			if (method === 'POST' && path === '/products') throw new ParasutApiError(422, [{ detail: 'Kod kullanımda' }]);
			throw new Error(`beklenmeyen ${method} ${path} ${JSON.stringify(o?.query ?? {})}`);
		});
		await seed(s.kv);
		const res = await createDraftInvoices({ rawOrders: orders, kv: s.kv, parasut: s.parasut, vatRate: 20 }, { apply: true, only: '1' });
		expect(res.outcomes.find((o) => o.orderId === '1')).toMatchObject({ action: 'error' });
		expect(s.posts).toHaveLength(0);
	});
});

describe('renderDraftInvoicesPage', () => {
	it('önizleme: satır ve ürün durumu, tek sipariş ve hepsi butonları, kişisel veri yok', () => {
		const page = renderDraftInvoicesPage(
			{
				alreadyInvoiced: 3,
				remaining: 0,
				outcomes: [
					{
						orderId: '1',
						date: '2026-11-18',
						total: '240.00',
						action: 'will_create',
						lines: [
							{ productCode: 'SHOPIER-11', description: 'Dijital Ürün A', quantity: 2, grossUnit: '120.00', netUnit: 100, vatRate: 20, product: { status: 'would_create' } },
							{ productCode: 'SHOPIER-KARGO', description: 'Kargo', quantity: 1, grossUnit: '0.00', netUnit: 0, vatRate: 20, product: { status: 'found', id: '77' } },
						],
					},
					{ orderId: '3', date: '2026-11-20', total: '240.00', action: 'skipped', reason: 'has_discount', detail: 'indirimli sipariş' },
				],
			},
			false,
			20,
		);
		expect(page).toContain('Dijital Ürün A');
		expect(page).toContain("Paraşüt'te ürün oluşturulacak: SHOPIER-11");
		expect(page).toContain('Paraşüt ürünü #77 (SHOPIER-KARGO)');
		expect(page).toContain('name="only" value="1"');
		expect(page).toContain('İndirimli sipariş: elle kesin');
		expect(page).toContain('DENEME');
		expect(page).not.toContain('Ayşe');
	});
});

describe('Paraşüt fatura linki', async () => {
	const { parasutInvoiceUrl, parasutInvoiceLink } = await import('../../src/admin/pages');
	it('firma no ve fatura ID rakamsa adres üretir; değilse null', () => {
		expect(parasutInvoiceUrl('737675', '1109325660')).toBe('https://uygulama.parasut.com/737675/satislar/1109325660');
		expect(parasutInvoiceUrl(' 737675 ', '1')).toBe('https://uygulama.parasut.com/737675/satislar/1');
		expect(parasutInvoiceUrl(undefined, '1')).toBeNull();
		expect(parasutInvoiceUrl('', '1')).toBeNull();
		expect(parasutInvoiceUrl('73a', '1')).toBeNull();
		expect(parasutInvoiceUrl('737675', '1/../x')).toBeNull();
	});
	it('link üretilemezse yalnızca etiket', () => {
		expect(parasutInvoiceLink(undefined, '1', '#1')).toBe('#1');
		expect(parasutInvoiceLink('5', '1', '#1')).toContain('href="https://uygulama.parasut.com/5/satislar/1" target="_blank" rel="noopener"');
	});
	it('taslak fatura sonuçları: oluşturulan ve zaten var olan faturalar linkli', () => {
		const page = renderDraftInvoicesPage(
			{
				alreadyInvoiced: 0,
				remaining: 0,
				outcomes: [
					{ orderId: '1', date: '2026-11-18', total: '240.00', action: 'created', invoiceId: '501', productsCreated: [], totalMatches: true, parasutTotal: '240.0' },
					{ orderId: '2', date: '2026-11-18', total: '240.00', action: 'already_exists', invoiceId: '502' },
				] as never,
			},
			true,
			20,
			undefined,
			'737675',
		);
		expect(page).toContain('href="https://uygulama.parasut.com/737675/satislar/501"');
		expect(page).toContain('href="https://uygulama.parasut.com/737675/satislar/502"');
	});
});
