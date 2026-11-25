import { describe, expect, it } from 'vitest';
import { contactKvKey, customerKey, normalizeEmail, normalizePhone, pickContactInfo, toParasutContact } from '../../src/customers/normalize';
import { makeOrder } from '../fixtures';

describe('normalizeEmail', () => {
	it.each([
		['  Ayse.Ornek@Example.COM ', 'ayse.ornek@example.com'],
		['a@b.co', 'a@b.co'],
		['\tA@B.CO\n', 'a@b.co'],
	])('%j → %s', (input, expected) => expect(normalizeEmail(input)).toBe(expected));

	it.each([[''], ['   '], ['ayse'], ['ayse@'], ['@example.com'], ['a b@c.d'], [null], [undefined]])('%j → null', (input) =>
		expect(normalizeEmail(input)).toBeNull(),
	);
});

describe('normalizePhone', () => {
	it.each([
		['+90 555 000 00 00', '905550000000'],
		['+90 (555) 000-00-00', '905550000000'],
		['0090 555 000 00 00', '905550000000'],
		['+49 30 1234567', '49301234567'],
	])('%j → %s', (input, expected) => expect(normalizePhone(input)).toBe(expected));

	it.each([
		['0555 000 00 00', 'ülke kodu yok: varsayılan ülke kodu eklenmez'],
		['555 000 00 00', 'ülke kodu yok'],
		['+90', 'çok kısa'],
		['+1234567890123456', 'E.164 sınırından uzun'],
		['', 'boş'],
	])('%j → null (%s)', (input) => expect(normalizePhone(input)).toBeNull());
});

describe('customerKey', () => {
	it('e-posta varsa e-posta (normalize)', () => {
		expect(customerKey({ email: ' X@Y.COM ', phone: '+90 555 000 00 00' })).toEqual({ kind: 'email', value: 'x@y.com' });
	});
	it('e-posta yoksa/geçersizse telefon', () => {
		expect(customerKey({ email: '', phone: '+90 555 000 00 00' })).toEqual({ kind: 'phone', value: '905550000000' });
		expect(customerKey({ email: 'gecersiz', phone: '+90 555 000 00 00' })).toEqual({ kind: 'phone', value: '905550000000' });
	});
	it('ikisi de yoksa null', () => {
		expect(customerKey({ email: '', phone: '0555 000 00 00' })).toBeNull();
	});
	it('aynı müşteri farklı yazımlarla aynı KV anahtarını üretir', () => {
		const a = customerKey({ email: 'Ayse@Example.com' })!;
		const b = customerKey({ email: ' ayse@example.COM' })!;
		expect(contactKvKey(a)).toBe(contactKvKey(b));
		expect(contactKvKey(a)).toBe('contact:ayse@example.com');
	});
});

describe('pickContactInfo', () => {
	it('billing boşsa (Shopier’de gözlenen) shipping', () => {
		const order = makeOrder();
		expect(pickContactInfo(order)).toBe(order.shippingInfo);
	});
	it('billing doluysa billing', () => {
		const order = makeOrder({ billingInfo: { firstName: 'Fatura', lastName: 'Kişisi', email: 'f@k.com' } });
		expect(pickContactInfo(order)).toBe(order.billingInfo);
	});
});

describe('toParasutContact', () => {
	it('alanları eşler, e-postayı normalize eder', () => {
		expect(toParasutContact(makeOrder().shippingInfo)).toEqual({
			name: 'Ayşe Örnek',
			account_type: 'customer',
			contact_type: 'person',
			email: 'ayse.ornek@example.com',
			phone: '+90 555 000 00 00',
			address: 'Örnek Mah. Test Sok. No:1',
			city: 'İstanbul',
			district: 'Kadıköy',
			postal_code: '34000',
			country: 'Türkiye',
		});
	});
	it('TCKN boş ve varsayılan verilmemişse tax_number gönderilmez', () => {
		const attrs = toParasutContact(makeOrder({}, { nationalId: '' }).shippingInfo)!;
		expect('tax_number' in attrs).toBe(false);
	});
	it('TCKN boşsa varsayılan (DEFAULT_TAX_NUMBER) yazılır', () => {
		expect(toParasutContact(makeOrder({}, { nationalId: ' ' }).shippingInfo, { taxNumber: '11111111111' })!.tax_number).toBe('11111111111');
	});
	it('TCKN doluysa varsayılan yerine gerçek değer gider', () => {
		expect(toParasutContact(makeOrder({}, { nationalId: '12345678950' }).shippingInfo, { taxNumber: '11111111111' })!.tax_number).toBe('12345678950');
	});
	it('company alanı (içeriği teyit edilmedi) Paraşüt’e gönderilmez, tip person kalır', () => {
		const attrs = toParasutContact(makeOrder({}, { company: 'Örnek Ltd.' }).shippingInfo)!;
		expect(attrs.contact_type).toBe('person');
		expect(JSON.stringify(attrs)).not.toContain('Örnek Ltd.');
	});
	it('ad soyad yoksa null', () => {
		expect(toParasutContact(makeOrder({}, { firstName: ' ', lastName: '' }).shippingInfo)).toBeNull();
	});
});

describe('toParasutContact: varsayılan il/ilçe', () => {
	const defaults = { taxNumber: '11111111111', city: 'İstanbul', district: 'Beyoğlu' };

	it('il ve ilçe ikisi de boşsa (Shopier’de gözlenen) varsayılanlar yazılır; adres satırı korunur', () => {
		const attrs = toParasutContact(makeOrder({}, { city: '', district: '  ' }).shippingInfo, defaults)!;
		expect(attrs).toMatchObject({ city: 'İstanbul', district: 'Beyoğlu', address: 'Örnek Mah. Test Sok. No:1' });
	});

	it('il ve ilçe alanları hiç yoksa da varsayılanlar yazılır', () => {
		const info = { ...makeOrder().shippingInfo };
		delete info.city;
		delete info.district;
		expect(toParasutContact(info, defaults)).toMatchObject({ city: 'İstanbul', district: 'Beyoğlu' });
	});

	it('Shopier’den il ve ilçe geliyorsa onlar kullanılır', () => {
		expect(toParasutContact(makeOrder({}, { city: 'İzmir', district: 'Bornova' }).shippingInfo, defaults)).toMatchObject({ city: 'İzmir', district: 'Bornova' });
	});

	it('yalnızca il doluysa ilçeye varsayılan yazılmaz (tutarsız il/ilçe olmasın)', () => {
		const attrs = toParasutContact(makeOrder({}, { city: 'Ankara', district: '' }).shippingInfo, defaults)!;
		expect(attrs.city).toBe('Ankara');
		expect('district' in attrs).toBe(false);
	});

	it('yalnızca ilçe doluysa ile varsayılan yazılmaz', () => {
		const attrs = toParasutContact(makeOrder({}, { city: '', district: 'Çankaya' }).shippingInfo, defaults)!;
		expect(attrs.district).toBe('Çankaya');
		expect('city' in attrs).toBe(false);
	});

	it('varsayılan verilmemişse il/ilçe gönderilmez', () => {
		const attrs = toParasutContact(makeOrder({}, { city: '', district: '' }).shippingInfo)!;
		expect('city' in attrs || 'district' in attrs).toBe(false);
	});
});
