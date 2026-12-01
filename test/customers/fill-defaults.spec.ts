import { describe, expect, it, vi } from 'vitest';
import { renderContactDefaultsPage } from '../../src/admin/pages';
import { DEFAULTS_OK_KEY, fillMissingContactDefaults, missingDefaults, readCompleteContacts, rememberCompleteContacts } from '../../src/customers/fill-defaults';
import { MemoryKv } from '../fixtures';
import { ParasutClient, SlidingWindowRateLimiter } from '../../src/parasut/client';
import { fakeClock, fakeFetch, json } from '../helpers';

const DEFAULTS = { taxNumber: '11111111111', city: 'İstanbul', district: 'Beyoğlu' };

function contact(id: string, attributes: Record<string, unknown>, relationships: Record<string, unknown> = { category: { data: null }, contact_people: { data: [] } }) {
	return json({ data: { id, type: 'contacts', attributes, relationships } });
}

const fullAttrs = {
	name: 'Ayşe Örnek',
	email: 'ayse@example.com',
	phone: '+90 555 000 00 00',
	address: 'Örnek Mah.',
	city: null,
	district: '',
	country: 'Türkiye',
	contact_type: 'person',
	account_type: 'customer',
	tax_number: '11111111111',
	tax_office: null,
	balance: '0.0', // readOnly: geri gönderilmemeli
	created_at: '2026-11-24',
	untrackable: false,
};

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
	return { http, parasut };
}

describe('missingDefaults', () => {
	it.each([
		['hepsi boş', { tax_number: null, city: '', district: null }, { tax_number: '11111111111', city: 'İstanbul', district: 'Beyoğlu' }],
		['TCKN dolu, il/ilçe boş', { tax_number: '123', city: '', district: '' }, { city: 'İstanbul', district: 'Beyoğlu' }],
		['il dolu, ilçe boş → il/ilçe dokunulmaz', { tax_number: '123', city: 'Ankara', district: '' }, {}],
		['ilçe dolu, il boş → il/ilçe dokunulmaz', { tax_number: '123', city: '', district: 'Çankaya' }, {}],
		['hepsi dolu', { tax_number: '123', city: 'İzmir', district: 'Bornova' }, {}],
	])('%s', (_n, attrs, expected) => {
		expect(missingDefaults(attrs, DEFAULTS)).toEqual(expected);
	});

	it('varsayılan tanımlı değilse o alan doldurulmaz', () => {
		expect(missingDefaults({ tax_number: '', city: '', district: '' }, { taxNumber: '11111111111' })).toEqual({ tax_number: '11111111111' });
	});
});

describe('fillMissingContactDefaults', () => {
	it('deneme: yalnızca okur, eksik alanları listeler, PUT atmaz', async () => {
		const { http, parasut } = setup(contact('1', fullAttrs));
		const out = await fillMissingContactDefaults(['1'], DEFAULTS, parasut, { apply: false });
		expect(out).toEqual([{ contactId: '1', action: 'will_update', fields: ['city', 'district'] }]);
		expect(http.calls.map((c) => c.method)).toEqual(['GET']);
		expect(new URL(http.calls[0].url).searchParams.get('include')).toBe('category,contact_people');
	});

	it('ad yalnızca ayrı haritaya yazılır, sonuçlara (loglanan) girmez', async () => {
		const { parasut } = setup(contact('1', { ...fullAttrs, name: '  Ayşe   Örnek ' }));
		const names = new Map<string, string>();
		const out = await fillMissingContactDefaults(['1'], DEFAULTS, parasut, { apply: false }, names);
		expect(names.get('1')).toBe('Ayşe Örnek');
		expect(JSON.stringify(out)).not.toContain('Ayşe');
	});

	it('gerçek: tüm yazılabilir alanları koruyarak yalnızca eksikleri doldurur', async () => {
		const { http, parasut } = setup(contact('1', fullAttrs), json({ data: { id: '1' } }));
		const out = await fillMissingContactDefaults(['1'], DEFAULTS, parasut, { apply: true });
		expect(out).toEqual([{ contactId: '1', action: 'updated', fields: ['city', 'district'] }]);

		const put = http.calls[1];
		expect(put.method).toBe('PUT');
		expect(new URL(put.url).pathname).toBe('/v4/115/contacts/1');
		expect(JSON.parse(put.body!).data.attributes).toEqual({
			name: 'Ayşe Örnek',
			email: 'ayse@example.com',
			phone: '+90 555 000 00 00',
			address: 'Örnek Mah.',
			country: 'Türkiye',
			contact_type: 'person',
			account_type: 'customer',
			tax_number: '11111111111',
			untrackable: false,
			city: 'İstanbul',
			district: 'Beyoğlu',
		});
	});

	it('TCKN ve il/ilçe birlikte eksikse ikisi de tek PUT ile dolar', async () => {
		const { http, parasut } = setup(contact('1', { ...fullAttrs, tax_number: '' }), json({ data: { id: '1' } }));
		const out = await fillMissingContactDefaults(['1'], DEFAULTS, parasut, { apply: true });
		expect(out).toEqual([{ contactId: '1', action: 'updated', fields: ['tax_number', 'city', 'district'] }]);
		expect(JSON.parse(http.calls[1].body!).data.attributes).toMatchObject({ tax_number: '11111111111', city: 'İstanbul', district: 'Beyoğlu' });
	});

	it('dolu TCKN ve dolu il/ilçeye asla dokunmaz', async () => {
		const { http, parasut } = setup(contact('1', { ...fullAttrs, tax_number: '12345678950', city: 'İzmir', district: 'Bornova' }));
		const out = await fillMissingContactDefaults(['1'], DEFAULTS, parasut, { apply: true });
		expect(out).toEqual([{ contactId: '1', action: 'skip_complete' }]);
		expect(http.calls).toHaveLength(1);
	});

	it.each([
		['kategori bağlı', { category: { data: { id: '9', type: 'item_categories' } }, contact_people: { data: [] } }],
		['yetkili kişi bağlı', { category: { data: null }, contact_people: { data: [{ id: '3', type: 'contact_people' }] } }],
		['ilişki bilgisi okunamadı', {}],
	])('%s → PUT atılmaz', async (detail, relationships) => {
		const { http, parasut } = setup(contact('1', fullAttrs, relationships));
		const out = await fillMissingContactDefaults(['1'], DEFAULTS, parasut, { apply: true });
		expect(out).toEqual([{ contactId: '1', action: 'skip_has_relationships', detail, fields: ['city', 'district'] }]);
		expect(http.calls).toHaveLength(1);
	});

	it('only: yalnızca seçilen kayıt güncellenir, diğerleri okunmaz bile', async () => {
		const { http, parasut } = setup(contact('2', fullAttrs), json({ data: { id: '2' } }));
		const out = await fillMissingContactDefaults(['3', '2', '1', '2'], DEFAULTS, parasut, { apply: true, only: '2' });
		expect(out).toEqual([
			{ contactId: '1', action: 'not_selected' },
			{ contactId: '2', action: 'updated', fields: ['city', 'district'] },
			{ contactId: '3', action: 'not_selected' },
		]);
		expect(http.calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual(['GET /v4/115/contacts/2', 'PUT /v4/115/contacts/2']);
	});

	it('bir kayıttaki hata diğerlerini durdurmaz', async () => {
		const { parasut } = setup(json({ errors: [{ title: 'Not Found' }] }, 404), contact('2', fullAttrs));
		const out = await fillMissingContactDefaults(['1', '2'], DEFAULTS, parasut, { apply: false });
		expect(out.map((o) => o.action)).toEqual(['error', 'will_update']);
	});
});

describe('renderContactDefaultsPage', () => {
	it('deneme: alanlar, tek kayıt ve hepsi butonları, varsayılanlar açıklamada', () => {
		const page = renderContactDefaultsPage(
			[
				{ contactId: '10', action: 'will_update', fields: ['city', 'district'] },
				{ contactId: '11', action: 'skip_complete' },
				{ contactId: '12', action: 'will_update', fields: ['tax_number', 'city', 'district'] },
			],
			false,
			DEFAULTS,
		);
		expect(page).toContain('İl, İlçe');
		expect(page).toContain('TCKN/VKN, İl, İlçe');
		expect(page).toContain('İstanbul / Beyoğlu');
		expect(page).toContain('action="/admin/contacts/defaults"');
		expect(page).toContain('name="only" value="10"');
		expect(page).toContain('Kalan 2 müşterinin hepsini güncelle');
		expect(page).toContain('DENEME');
	});

	it('hata varken buton yok', () => {
		const page = renderContactDefaultsPage([{ contactId: '10', action: 'error', error: 'x' }], false, DEFAULTS);
		expect(page).not.toContain('action="/admin/contacts/defaults"');
	});
});

describe('tam bulunan müşterileri hatırlama', () => {
	it('tam ve güncellenenleri ekler, yeni yoksa yazmaz', async () => {
		const kv = new MemoryKv();
		const known = await readCompleteContacts(kv);
		expect(known.size).toBe(0);
		const added = await rememberCompleteContacts(kv, known, [
			{ contactId: '1', action: 'skip_complete' },
			{ contactId: '2', action: 'updated', fields: ['city'] },
			{ contactId: '3', action: 'will_update', fields: ['city'] },
			{ contactId: '4', action: 'error', error: 'x' },
		]);
		expect(added).toBe(2);
		expect([...(await readCompleteContacts(kv))]).toEqual(['1', '2']);

		const put = vi.spyOn(kv, 'put');
		expect(await rememberCompleteContacts(kv, await readCompleteContacts(kv), [{ contactId: '1', action: 'skip_complete' }])).toBe(0);
		expect(put).not.toHaveBeenCalled();
	});

	it('bozuk kayıt boş liste sayılır', async () => {
		const kv = new MemoryKv();
		await kv.put(DEFAULTS_OK_KEY, '{bozuk');
		expect((await readCompleteContacts(kv)).size).toBe(0);
	});

	it('sayfa atlanan müşteri sayısını ve yeniden kontrol linkini gösterir', () => {
		const page = renderContactDefaultsPage([], false, DEFAULTS, undefined, 21);
		expect(page).toContain('21 müşterinin bilgileri daha önce tam bulundu');
		expect(page).toContain('href="/admin/contacts/defaults?hepsi=1"');
		expect(page).toContain('Kontrol edilecek yeni müşteri yok.');
	});
});
