import { describe, expect, it, vi } from 'vitest';
import type { ParasutRequester } from '../../src/customers/sync';
import { createDraftInvoices } from '../../src/invoices/create';
import { markOrderInvoiced, unmarkOrderInvoiced } from '../../src/invoices/mark';
import { buildInvoiceReport } from '../../src/invoices/status';
import { ParasutApiError } from '../../src/parasut/client';
import { makeOrder, MemoryKv } from '../fixtures';

const NOW = () => new Date('2026-11-30T12:00:00Z');

function parasutWith(invoice: Record<string, unknown> | 'missing') {
	const request = vi.fn(async (method: string, path: string) => {
		if (method === 'GET' && path === '/sales_invoices/777') {
			if (invoice === 'missing') throw new ParasutApiError(404, []);
			return { data: { id: '777', attributes: invoice } };
		}
		throw new Error(`beklenmeyen ${method} ${path}`);
	});
	return { request, parasut: { request } as unknown as ParasutRequester };
}

const order = { id: '900000001', total: '250.00' };

describe('markOrderInvoiced', () => {
	it('fatura varsa ve tutar tutuyorsa işaretler; yalnızca GET atar', async () => {
		const kv = new MemoryKv();
		await kv.put('order:900000001', JSON.stringify({ contactId: 'C1', contactAt: 'x' }));
		const p = parasutWith({ item_type: 'invoice', net_total: '250.0', invoice_no: 'ABC2026000000001', order_no: null });
		const r = await markOrderInvoiced(order, '777', { kv, parasut: p.parasut, now: NOW });
		expect(r).toEqual({ ok: true, invoiceId: '777', invoiceNo: 'ABC2026000000001' });
		expect(JSON.parse(kv.map.get('order:900000001')!)).toEqual({
			contactId: 'C1',
			contactAt: 'x',
			markedInvoice: { id: '777', invoiceNo: 'ABC2026000000001', at: '2026-11-30T12:00:00.000Z' },
			invoiceId: '777',
			invoiceAt: '2026-11-30T12:00:00.000Z',
			invoiceTotalMatches: true,
		});
		expect(p.request.mock.calls.map((c) => c[0])).toEqual(['GET']);
	});

	it.each([
		['yok (404)', 'missing' as const, 'not_found'],
		['satış faturası değil', { item_type: 'estimate', net_total: '250.0' }, 'not_invoice'],
		['başka siparişin faturası', { item_type: 'invoice', net_total: '250.0', order_no: '900000002' }, 'other_order'],
		['tutar tutmuyor', { item_type: 'invoice', net_total: '240.0' }, 'amount_mismatch'],
	])('%s → işaretlemez', async (_n, invoice, reason) => {
		const kv = new MemoryKv();
		const r = await markOrderInvoiced(order, '777', { kv, parasut: parasutWith(invoice).parasut });
		expect(r).toMatchObject({ ok: false, reason });
		expect(kv.puts).toHaveLength(0);
	});

	it('zaten faturası kayıtlı ya da işaretli siparişe Paraşüt’e sormadan reddeder', async () => {
		const kv = new MemoryKv();
		const p = parasutWith({ item_type: 'invoice', net_total: '250.0' });
		await kv.put('order:900000001', JSON.stringify({ contactId: 'C1', invoiceId: 'inv-1' }));
		expect(await markOrderInvoiced(order, '777', { kv, parasut: p.parasut })).toMatchObject({ ok: false, reason: 'already_has_invoice' });
		await kv.put('order:900000001', JSON.stringify({ markedInvoice: { id: '5', invoiceNo: null, at: 'x' }, invoiceId: '5' }));
		expect(await markOrderInvoiced(order, '777', { kv, parasut: p.parasut })).toMatchObject({ ok: false, reason: 'already_marked' });
		expect(p.request).not.toHaveBeenCalled();
	});
});

describe('unmarkOrderInvoiced', () => {
	it('işareti ve onun yazdığı fatura alanlarını kaldırır, müşteri bağlantısı kalır', async () => {
		const kv = new MemoryKv();
		await kv.put('order:1', JSON.stringify({ contactId: 'C1', contactAt: 'x', markedInvoice: { id: '7', invoiceNo: null, at: 'y' }, invoiceId: '7', invoiceAt: 'y', invoiceTotalMatches: true }));
		expect(await unmarkOrderInvoiced('1', kv)).toBe(true);
		expect(JSON.parse(kv.map.get('order:1')!)).toEqual({ contactId: 'C1', contactAt: 'x' });
	});
	it('müşterisi olmayan siparişte kaydı tamamen siler; işaret yoksa false', async () => {
		const kv = new MemoryKv();
		await kv.put('order:1', JSON.stringify({ markedInvoice: { id: '7', invoiceNo: null, at: 'y' }, invoiceId: '7', invoiceAt: 'y', invoiceTotalMatches: true }));
		expect(await unmarkOrderInvoiced('1', kv)).toBe(true);
		expect(kv.map.has('order:1')).toBe(false);
		expect(await unmarkOrderInvoiced('1', kv)).toBe(false);
	});
});

describe('fatura durumu ve oluşturma: işaretli ve onay bekleyen siparişler', () => {
	const orders = [
		makeOrder({ id: '1', dateCreated: '2026-11-18T10:00:00+0300' }),
		makeOrder({ id: '2', dateCreated: '2026-11-19T10:00:00+0300' }),
		makeOrder({ id: '3', dateCreated: '2026-11-20T10:00:00+0300' }),
	];
	async function seed() {
		const kv = new MemoryKv();
		// 1: müşterisi var, faturası elle işaretli (fatura C1'de, tutarı aynı: başka siparişe tutarla eşleşmemeli)
		await kv.put('order:1', JSON.stringify({ contactId: 'C1', markedInvoice: { id: 'm1', invoiceNo: 'X1', at: 'x' }, invoiceId: 'm1' }));
		// 2: aynı müşteri C1, faturası yok
		await kv.put('order:2', JSON.stringify({ contactId: 'C1' }));
		// 3: müşteri onayı bekliyor
		await kv.put('review:3', JSON.stringify({ orderId: '3', candidates: [] }));
		const request = vi.fn(async (method: string, path: string) => {
			if (method === 'GET' && path === '/sales_invoices') {
				return { data: [{ id: 'm1', attributes: { item_type: 'invoice', net_total: '250.0', issue_date: '2026-11-19', order_no: null }, relationships: { contact: { data: { id: 'C1', type: 'contacts' } } } }] };
			}
			throw new Error(`beklenmeyen ${method} ${path}`);
		});
		return { kv, parasut: { request } as unknown as ParasutRequester };
	}

	it('rapor: işaretli → marked, onay bekleyen → contact_review; işaretli fatura başka siparişe eşlenmez', async () => {
		const { kv, parasut } = await seed();
		const rows = await buildInvoiceReport({ listOrders: async () => orders, kv, parasut });
		const state = Object.fromEntries(rows.map((r) => [r.orderId, r.state]));
		expect(state).toEqual({ '1': 'marked', '2': 'no_invoice', '3': 'contact_review' });
		expect(rows.find((r) => r.orderId === '1')!.invoice).toMatchObject({ id: 'm1', matchedBy: 'manual' });
	});

	it('taslak oluşturma: işaretliyi faturalı sayar, onay bekleyeni atlar', async () => {
		const { kv, parasut } = await seed();
		const r = await createDraftInvoices({ rawOrders: orders, kv, parasut, vatRate: 20 }, { apply: false });
		expect(r.alreadyInvoiced).toBe(1);
		expect(r.outcomes.find((o) => o.orderId === '3')).toMatchObject({ action: 'skipped', reason: 'contact_review' });
	});
});

describe('panel görünümü', async () => {
	const { renderInvoicesPage, renderContactReviewPage } = await import('../../src/admin/pages');
	it('fatura durumu: işaretlenebilir satırda form, işaretlide "kaldır", diğerlerinde işlem yok', () => {
		const html = renderInvoicesPage(
			[
				{ orderId: '1', date: '2026-11-18', total: '250.00', contactId: 'C1', state: 'no_invoice' },
				{ orderId: '2', date: '2026-11-18', total: '250.00', contactId: 'C1', state: 'marked', invoice: { id: '77', invoiceNo: 'X1', matchedBy: 'manual', eDocumentType: null } },
				{ orderId: '3', date: '2026-11-18', total: '250.00', contactId: null, state: 'contact_review' },
				{ orderId: '4', date: '2026-11-18', total: '250.00', contactId: 'C1', state: 'invoiced_draft', invoice: { id: '78', invoiceNo: null, matchedBy: 'order_no', eDocumentType: null } },
			],
			'hepsi',
			undefined,
		);
		expect(html.match(/action="\/admin\/invoices\/mark"/g)).toHaveLength(3);
		expect(html).toContain('name="order" value="1"');
		expect(html).toContain('İşareti kaldır');
		expect(html).toContain('(elle işaretlendi)');
		expect(html).toContain('href="/admin/contacts/review"');
		expect(html).not.toContain('name="order" value="4"');
	});
	it('fatura durumu: firma no verilince fatura numarası Paraşüt’teki fatura sayfasına link olur', () => {
		const rows = [
			{ orderId: '2', date: '2026-11-18', total: '250.00', contactId: 'C1', state: 'marked' as const, invoice: { id: '77', invoiceNo: 'X1', matchedBy: 'manual' as const, eDocumentType: null } },
			{ orderId: '4', date: '2026-11-18', total: '250.00', contactId: 'C1', state: 'invoiced_draft' as const, invoice: { id: '78', invoiceNo: null, matchedBy: 'order_no' as const, eDocumentType: null } },
		];
		const html = renderInvoicesPage(rows, 'hepsi', undefined, undefined, '737675');
		expect(html).toContain('href="https://uygulama.parasut.com/737675/satislar/77" target="_blank" rel="noopener"');
		expect(html).toContain('href="https://uygulama.parasut.com/737675/satislar/78"');
		expect(html).toMatch(/>X1 · #77 ↗<\/a>/);
		expect(renderInvoicesPage(rows, 'hepsi', undefined)).not.toContain('uygulama.parasut.com');
	});
	it('müşteri onayı: aday başına "bağla", sipariş başına "yeni oluştur"; isim yok', () => {
		const html = renderContactReviewPage([
			{ orderId: '9', orderDate: '2026-11-19', total: '250.00', at: 'x', candidates: [{ contactId: '61', email: 'empty', phone: 'same' }, { contactId: '62', email: 'different', phone: 'unknown' }] },
		]);
		expect(html.match(/name="decision" value="link"/g)).toHaveLength(2);
		expect(html.match(/name="decision" value="create"/g)).toHaveLength(1);
		expect(html).toContain('e-postası boş · telefonu aynı');
	});
});

describe('müşteri aktarımı: ad soyad onayı (deneme)', () => {
	const result = (outcomes: Array<Record<string, unknown>>) => ({
		params: { since: '2026-11-01', limit: 25, dryRun: true },
		matched: outcomes.length,
		remaining: 0,
		outcomes,
	});

	it('deneme satırı karar sayfasına link vermez, uygulayınca beklemeye alınacağını söyler', async () => {
		const { renderBackfillPage } = await import('../../src/admin/pages');
		const html = renderBackfillPage(result([{ orderId: '400000001', date: '2026-11-20', action: 'would_review', candidates: ['61'] }]) as never);
		expect(html).toContain('uygulayınca beklemeye alınır');
		expect(html).not.toContain('>Karar ver</a>');
	});

	it('yalnızca onay bekleyecek siparişler varsa da Uygula butonu çıkar', async () => {
		const { renderBackfillPage } = await import('../../src/admin/pages');
		const html = renderBackfillPage(result([{ orderId: '400000001', date: '2026-11-20', action: 'would_review', candidates: ['61'] }]) as never);
		expect(html).toContain('<form method="POST" action="/admin/backfill"');
	});

	it('gerçek çalıştırmada karar linki var', async () => {
		const { renderBackfillPage } = await import('../../src/admin/pages');
		const html = renderBackfillPage({ ...result([{ orderId: '400000001', date: '2026-11-20', action: 'needs_review', candidates: ['61'] }]), params: { since: '2026-11-01', limit: 25, dryRun: false } } as never);
		expect(html).toContain('href="/admin/contacts/review"');
	});
});

describe('Paraşüt müşteri kartı linki', async () => {
	const pages = await import('../../src/admin/pages');
	const C = '737675';
	const card = (id: string) => `href="https://uygulama.parasut.com/${C}/musteriler/${id}" target="_blank" rel="noopener"`;

	it('adres kalıbı; rakam değilse link yok', () => {
		expect(pages.parasutUrl(C, 'musteriler', '1025284671')).toBe('https://uygulama.parasut.com/737675/musteriler/1025284671');
		expect(pages.parasutContactLink(C, 'C1')).toBe('C1');
		expect(pages.parasutContactLink(undefined, '61')).toBe('61');
	});

	it('müşteri onayı: aday contact ID’leri kartına linkli', () => {
		const html = pages.renderContactReviewPage(
			[{ orderId: '9', orderDate: '2026-11-19', total: '250.00', at: 'x', candidates: [{ contactId: '61', email: 'empty', phone: 'same' }] }],
			undefined,
			undefined,
			C,
		);
		expect(html).toContain(card('61'));
	});

	it('fatura durumu: Paraşüt contact sütunu linkli', () => {
		const html = pages.renderInvoicesPage([{ orderId: '1', date: '2026-11-18', total: '250.00', contactId: '62', state: 'no_invoice' }], 'hepsi', undefined, undefined, C);
		expect(html).toContain(card('62'));
	});

	it('eksik müşteri bilgileri: ad altındaki ID linkli, ad düz metin', () => {
		const html = pages.renderContactDefaultsPage(
			[{ contactId: '63', action: 'skip_complete' }] as never,
			false,
			{ taxNumber: '11111111111', city: 'İstanbul', district: 'Beyoğlu' } as never,
			new Map([['63', 'Ayşe Deneme']]),
			0,
			C,
		);
		expect(html).toContain(`${card('63')} title="Paraşüt'te aç">63 ↗</a>`);
		expect(html).toContain('>Ayşe Deneme</span>');
	});

	it('müşteri aktarımı: sonuç ve aday contact ID’leri linkli', () => {
		const html = pages.renderBackfillPage(
			{
				params: { since: '2026-11-01', limit: 25, dryRun: false },
				matched: 2,
				remaining: 0,
				outcomes: [
					{ orderId: '1', date: '2026-11-20', action: 'created', contactId: '64' },
					{ orderId: '2', date: '2026-11-20', action: 'needs_review', candidates: ['65', '66'] },
				],
			} as never,
			undefined,
			C,
		);
		for (const id of ['64', '65', '66']) expect(html).toContain(card(id));
	});
});

describe('tarih aralığı seçici', async () => {
	const pages = await import('../../src/admin/pages');
	const { rangeView } = await import('../../src/dates');
	const NOW = new Date('2026-12-02T09:00:00Z');
	const row = { orderId: '1', date: '2026-11-28', total: '250.00', contactId: 'C1', state: 'no_invoice' as const };

	it('fatura durumu: hazır aralıklar, seçili olan işaretli, durum filtresi korunur; taslak linki tarihi taşır', () => {
		const html = pages.renderInvoicesPage([row], 'faturasiz', '2026-11-18', undefined, undefined, rangeView('2026-11-18', NOW));
		for (const label of ['Son 7 gün', 'Son 2 hafta', 'Son 1 ay', 'Son 2 ay']) expect(html).toContain(`>${label}</a>`);
		expect(html).toContain('href="/admin/invoices?durum=faturasiz&#38;since=2026-11-18" class="inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition bg-gray-100');
		expect(html).toContain('href="/admin/invoices/create?since=2026-11-18"');
		expect(html).toContain('name="date" value="2026-11-28"');
		expect(html).not.toContain('Sipariş listesi eksik');
	});

	it('liste sayfa sınırına takıldıysa uyarı', () => {
		const html = pages.renderInvoicesPage([row], 'hepsi', '2025-01-01', undefined, undefined, rangeView('2025-01-01', NOW, true));
		expect(html).toContain('Sipariş listesi eksik');
		expect(html).toContain('1000');
	});

	it('taslak fatura: oluşturma formları başlangıç tarihini taşır', () => {
		const html = pages.renderDraftInvoicesPage(
			{ alreadyInvoiced: 0, remaining: 0, outcomes: [{ orderId: '1', date: '2026-11-28', total: '250.00', action: 'will_create', lines: [] }] } as never,
			false,
			20,
			undefined,
			undefined,
			rangeView('2026-11-02', NOW),
		);
		expect(html.match(/<input type="hidden" name="since" value="2026-11-02">/g)).toHaveLength(2);
		expect(html).toContain('href="/admin/invoices/create?since=2026-11-25"');
		expect(html).toContain('href="/admin/invoices?since=2026-11-02"');
	});

	it('müşteri aktarımı: hazır aralıklar deneme çalıştırır, varsayılan son 7 gün', () => {
		const html = pages.renderBackfillFormPage('2026-11-25', rangeView('2026-11-25', NOW));
		expect(html).toContain('href="/admin/backfill?since=2026-10-03&#38;limit=15"');
		expect(html).toContain('value="2026-11-25" required');
	});
});
