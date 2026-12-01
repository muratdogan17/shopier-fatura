import { describe, expect, it, vi } from 'vitest';
import { syncOrderContact, type SyncContext } from '../../src/customers/sync';
import { ParasutClient, SlidingWindowRateLimiter } from '../../src/parasut/client';
import { fakeClock, fakeFetch, json } from '../helpers';
import { makeOrder, MemoryKv } from '../fixtures';

function setup(...responders: Parameters<typeof fakeFetch>) {
	const clock = fakeClock();
	const http = fakeFetch(...responders);
	const parasut = new ParasutClient({
		companyId: '115',
		tokens: { getAccessToken: vi.fn(async () => 't'), refreshAfterUnauthorized: vi.fn(async () => 't2') },
		fetch: http.fn,
		sleep: clock.sleep,
		now: clock.now,
		rateLimiter: new SlidingWindowRateLimiter(10, 10_000, clock.now, clock.sleep),
	});
	const kv = new MemoryKv();
	const ctx = (dryRun = false): SyncContext => ({ kv, parasut, dryRun, now: () => new Date('2026-11-24T12:00:00Z'), runCache: new Map() });
	return { http, kv, ctx };
}

const contactsList = (...contacts: Array<{ id: string; email: string }>) =>
	json({ data: contacts.map((c) => ({ id: c.id, type: 'contacts', attributes: { email: c.email } })) });

describe('syncOrderContact: bul/oluştur', () => {
	it('KV’de yok, Paraşüt’te yok → arar, oluşturur, KV’ye yazar', async () => {
		const { http, kv, ctx } = setup(contactsList(), contactsList(), json({ data: { id: '777', type: 'contacts' } }, 201));
		const out = await syncOrderContact(makeOrder(), ctx());

		expect(out).toEqual({ orderId: '400000001', action: 'created', contactId: '777' });
		const search = new URL(http.calls[0].url);
		expect(search.searchParams.get('filter[email]')).toBe('ayse.ornek@example.com');
		const body = JSON.parse(http.calls[2].body!);
		expect(body.data.type).toBe('contacts');
		expect(body.data.attributes).toMatchObject({ name: 'Ayşe Örnek', email: 'ayse.ornek@example.com', account_type: 'customer' });
		expect(kv.map.get('contact:ayse.ornek@example.com')).toBe('777');
		expect(JSON.parse(kv.map.get('order:400000001')!)).toEqual({ contactId: '777', contactAt: '2026-11-24T12:00:00.000Z' });
	});

	it('yeni müşteride TCKN yoksa defaultTaxNumber yazılır', async () => {
		const { http, ctx } = setup(contactsList(), contactsList(), json({ data: { id: '777' } }, 201));
		await syncOrderContact(makeOrder(), { ...ctx(), contactDefaults: { taxNumber: '11111111111' } });
		expect(JSON.parse(http.calls[2].body!).data.attributes.tax_number).toBe('11111111111');
	});

	it('yeni müşteride il/ilçe yoksa varsayılan il/ilçe gönderilir', async () => {
		const { http, ctx } = setup(contactsList(), contactsList(), json({ data: { id: '777' } }, 201));
		await syncOrderContact(makeOrder({}, { city: '', district: '' }), {
			...ctx(),
			contactDefaults: { taxNumber: '11111111111', city: 'İstanbul', district: 'Beyoğlu' },
		});
		expect(JSON.parse(http.calls[2].body!).data.attributes).toMatchObject({ city: 'İstanbul', district: 'Beyoğlu', tax_number: '11111111111' });
	});

	it('Paraşüt’te aynı e-posta (farklı büyük/küçük harf) varsa oluşturmaz, bağlar', async () => {
		const { http, kv, ctx } = setup(contactsList({ id: '55', email: 'AYSE.ORNEK@example.com' }));
		const out = await syncOrderContact(makeOrder(), ctx());
		expect(out).toEqual({ orderId: '400000001', action: 'linked', contactId: '55', via: 'search' });
		expect(http.calls).toHaveLength(1);
		expect(kv.map.get('contact:ayse.ornek@example.com')).toBe('55');
	});

	it('filtre kısmi eşleşme döndürürse (benzer e-posta) yeni kayıt açar', async () => {
		const { http, ctx } = setup(contactsList({ id: '56', email: 'xayse.ornek@example.com' }), contactsList(), json({ data: { id: '778' } }, 201));
		const out = await syncOrderContact(makeOrder(), ctx());
		expect(out).toMatchObject({ action: 'created', contactId: '778' });
		expect(http.calls).toHaveLength(3);
	});

	it('KV’de contact eşlemesi varsa Paraşüt’e hiç istek atmaz', async () => {
		const { http, kv, ctx } = setup();
		kv.map.set('contact:ayse.ornek@example.com', '99');
		const out = await syncOrderContact(makeOrder(), ctx());
		expect(out).toEqual({ orderId: '400000001', action: 'linked', contactId: '99', via: 'kv' });
		expect(http.calls).toHaveLength(0);
		expect(kv.map.has('order:400000001')).toBe(true);
	});

	it('yalnızca telefon: Paraşüt’te aranmaz (telefon filtresi yok), KV’de yoksa oluşturulur', async () => {
		const { http, kv, ctx } = setup(contactsList(), json({ data: { id: '800' } }, 201));
		const out = await syncOrderContact(makeOrder({}, { email: '' }), ctx());
		expect(out).toMatchObject({ action: 'created', contactId: '800' });
		expect(http.calls.map((c) => c.method)).toEqual(['GET', 'POST']);
		expect(new URL(http.calls[0].url).searchParams.get('filter[name]')).toBe('Ayşe Örnek');
		expect(kv.map.get('contact:905550000000')).toBe('800');
	});

	it('e-posta ve geçerli telefon yoksa atlanır, Paraşüt’e istek atılmaz', async () => {
		const { http, kv, ctx } = setup();
		const out = await syncOrderContact(makeOrder({}, { email: '', phone: '0555 000 00 00' }), ctx());
		expect(out).toEqual({ orderId: '400000001', action: 'skipped', reason: 'no_customer_key' });
		expect(http.calls).toHaveLength(0);
		expect(kv.puts).toHaveLength(0);
	});

	it('ödenmemiş sipariş atlanır', async () => {
		const { http, ctx } = setup();
		const out = await syncOrderContact(makeOrder({ paymentStatus: 'pending' }), ctx());
		expect(out).toMatchObject({ action: 'skipped', reason: 'not_paid' });
		expect(http.calls).toHaveLength(0);
	});

	it('Paraşüt hatası: sipariş kaydı yazılmaz (sonraki çalıştırma tekrar dener), hata mesajında kişisel veri yok', async () => {
		const { kv, ctx } = setup(
			contactsList(),
			contactsList(),
			json({ errors: [{ title: 'Geçersiz', detail: 'ayse.ornek@example.com hatalı', source: { pointer: '/data/attributes/email' } }] }, 422),
		);
		const out = await syncOrderContact(makeOrder(), ctx());
		expect(out.action).toBe('error');
		expect(JSON.stringify(out)).not.toContain('ayse');
		expect(kv.map.has('order:400000001')).toBe(false);
	});
});

describe('syncOrderContact: idempotency', () => {
	it('aynı sipariş ikinci kez işlenince Paraşüt’e istek atılmaz', async () => {
		const { http, ctx } = setup(contactsList(), contactsList(), json({ data: { id: '777' } }, 201));
		await syncOrderContact(makeOrder(), ctx());
		const second = await syncOrderContact(makeOrder(), ctx());
		expect(second).toEqual({ orderId: '400000001', action: 'already_done', contactId: '777' });
		expect(http.calls).toHaveLength(3);
	});

	it('aynı müşterinin iki siparişi tek müşteri kaydına bağlanır', async () => {
		const { http, ctx } = setup(contactsList(), contactsList(), json({ data: { id: '777' } }, 201));
		const c = ctx();
		await syncOrderContact(makeOrder({ id: '1' }), c);
		const second = await syncOrderContact(makeOrder({ id: '2' }, { email: 'AYSE.ORNEK@example.com' }), c);
		expect(second).toEqual({ orderId: '2', action: 'linked', contactId: '777', via: 'run' });
		expect(http.calls.filter((x) => x.method === 'POST')).toHaveLength(1);
	});

	it('KV yazımı yavaş yayılsa bile çalıştırma içi önbellek mükerrer oluşturmayı engeller', async () => {
		const { http, kv, ctx } = setup(contactsList(), contactsList(), json({ data: { id: '777' } }, 201));
		const c = ctx();
		kv.get = async () => null; // KV hep "boş" görünsün (eventual consistency)
		await syncOrderContact(makeOrder({ id: '1' }), c);
		const second = await syncOrderContact(makeOrder({ id: '2' }), c);
		expect(second).toMatchObject({ action: 'linked', via: 'run' });
		expect(http.calls).toHaveLength(3);
	});
});

describe('syncOrderContact: deneme modu', () => {
	it('arama yapar ama POST atmaz, KV’ye yazmaz', async () => {
		const { http, kv, ctx } = setup(contactsList(), contactsList());
		const out = await syncOrderContact(makeOrder(), ctx(true));
		expect(out).toEqual({ orderId: '400000001', action: 'would_create' });
		expect(http.calls.map((c) => c.method)).toEqual(['GET', 'GET']);
		expect(kv.puts).toHaveLength(0);
	});

	it('aynı müşterinin ikinci siparişi "bağlanacak" görünür', async () => {
		const { ctx } = setup(contactsList(), contactsList());
		const c = ctx(true);
		await syncOrderContact(makeOrder({ id: '1' }), c);
		expect(await syncOrderContact(makeOrder({ id: '2' }), c)).toMatchObject({ action: 'would_link', via: 'run' });
	});
});

const named = (...contacts: Array<{ id: string; name: string; email?: string | null; phone?: string | null }>) =>
	json({ data: contacts.map((c) => ({ id: c.id, type: 'contacts', attributes: { name: c.name, email: c.email ?? null, phone: c.phone ?? null } })) });

describe('syncOrderContact: ad soyad kontrolü (mükerrer önleme)', () => {
	it('e-postayla bulunamayan ama ad soyadı tam tutan müşteri varsa oluşturmaz, beklemeye alır', async () => {
		const { http, kv, ctx } = setup(
			contactsList(),
			named({ id: '61', name: '  AYŞE   örnek ', email: null, phone: '0555 000 00 00' }, { id: '62', name: 'Ayşe Örnekoğlu' }),
		);
		const out = await syncOrderContact(makeOrder(), ctx());
		expect(out).toEqual({ orderId: '400000001', action: 'needs_review', candidates: ['61'] });
		expect(http.calls.map((c) => c.method)).toEqual(['GET', 'GET']);
		expect(kv.map.has('order:400000001')).toBe(false);
		expect(kv.map.has('contact:ayse.ornek@example.com')).toBe(false);
		const review = JSON.parse(kv.map.get('review:400000001')!);
		expect(review).toMatchObject({ orderId: '400000001', orderDate: '2026-11-18', total: '250.00', candidates: [{ contactId: '61', email: 'empty', phone: 'same' }] });
		// Kayıtta kişisel veri yok.
		expect(JSON.stringify(review)).not.toMatch(/ayse|Ayşe|555/i);
	});

	it('beklemedeki sipariş tekrar işlenince Paraşüt’e sorulmaz', async () => {
		const { http, ctx } = setup(contactsList(), named({ id: '61', name: 'Ayşe Örnek', email: 'baska@example.com' }), contactsList());
		await syncOrderContact(makeOrder(), ctx());
		const again = await syncOrderContact(makeOrder(), ctx());
		expect(again).toMatchObject({ action: 'needs_review', candidates: ['61'] });
		// İkinci turda yalnızca e-posta araması (karar kaydı varken ad araması yok).
		expect(http.calls).toHaveLength(3);
	});

	it('karar "bağla": seçilen müşteriye bağlar, e-posta eşlemesini yazar, onay kaydını siler', async () => {
		const { http, kv, ctx } = setup(contactsList());
		kv.map.set('review:400000001', JSON.stringify({ orderId: '400000001', orderDate: '2026-11-18', total: '250.00', candidates: [{ contactId: '61', email: 'empty', phone: 'same' }], at: 'x', decision: { kind: 'link', contactId: '61' } }));
		const out = await syncOrderContact(makeOrder(), ctx());
		expect(out).toEqual({ orderId: '400000001', action: 'linked', contactId: '61', via: 'review' });
		expect(http.calls.map((c) => c.method)).toEqual(['GET']);
		expect(kv.map.get('contact:ayse.ornek@example.com')).toBe('61');
		expect(kv.map.has('review:400000001')).toBe(false);
	});

	it('karar "yeni oluştur": ad aramasını atlar, oluşturur, onay kaydını siler', async () => {
		const { http, kv, ctx } = setup(contactsList(), json({ data: { id: '900' } }, 201));
		kv.map.set('review:400000001', JSON.stringify({ orderId: '400000001', orderDate: '2026-11-18', total: '250.00', candidates: [], at: 'x', decision: { kind: 'create' } }));
		const out = await syncOrderContact(makeOrder(), ctx());
		expect(out).toEqual({ orderId: '400000001', action: 'created', contactId: '900' });
		expect(http.calls.map((c) => c.method)).toEqual(['GET', 'POST']);
		expect(kv.map.has('review:400000001')).toBe(false);
	});

	it('deneme modunda beklemeye almaz, yalnızca gösterir', async () => {
		const { kv, ctx } = setup(contactsList(), named({ id: '61', name: 'Ayşe Örnek' }));
		const out = await syncOrderContact(makeOrder(), ctx(true));
		expect(out).toEqual({ orderId: '400000001', action: 'would_review', candidates: ['61'] });
		expect(kv.puts).toHaveLength(0);
	});

	it('ad soyad farklı yazılmışsa (ş/s) eşleşme sayılmaz, oluşturur', async () => {
		const { ctx } = setup(contactsList(), named({ id: '61', name: 'Ayse Ornek' }), json({ data: { id: '901' } }, 201));
		expect(await syncOrderContact(makeOrder(), ctx())).toMatchObject({ action: 'created', contactId: '901' });
	});

	it('elle faturalı işaretlenmiş ve müşterisi olmayan sipariş atlanır', async () => {
		const { http, kv, ctx } = setup();
		kv.map.set('order:400000001', JSON.stringify({ markedInvoice: { id: '5', invoiceNo: null, at: 'x' }, invoiceId: '5' }));
		expect(await syncOrderContact(makeOrder(), ctx())).toEqual({ orderId: '400000001', action: 'skipped', reason: 'marked_invoiced' });
		expect(http.calls).toHaveLength(0);
	});
});
