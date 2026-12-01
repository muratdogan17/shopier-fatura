import type { ShopierContactInfo, ShopierOrder } from '../shopier/types';

/** CLAUDE.md: e-posta trim + lowercase. Geçersizse null. */
export function normalizeEmail(raw: string | undefined | null): string | null {
	const email = (raw ?? '').trim().toLowerCase();
	return /^[^\s@]+@[^\s@]+$/.test(email) ? email : null;
}

/**
 * CLAUDE.md: yalnızca rakamlar, ülke kodlu. Ülke kodu yalnızca açıkça yazılmışsa
 * ("+90 ..." ya da "0090 ...") kabul edilir; "0555..." gibi ülke kodu olmayan
 * numaralara varsayılan ülke kodu EKLENMEZ, null döner.
 * Shopier'de gözlenen format: "+99 999 999 99 99".
 */
export function normalizePhone(raw: string | undefined | null): string | null {
	const s = (raw ?? '').trim();
	let digits: string;
	if (s.startsWith('+')) digits = s.slice(1).replace(/\D/g, '');
	else if (s.startsWith('00')) digits = s.slice(2).replace(/\D/g, '');
	else return null;
	// E.164: ülke kodu dahil en fazla 15 hane; çok kısa olanlar numara değildir.
	return digits.length >= 8 && digits.length <= 15 ? digits : null;
}

/**
 * Ad soyad karşılaştırması için: Unicode NFC, Türkçe küçük harf, boşluklar
 * tekilleştirilmiş. "AYŞE  ÖRNEK" ile "Ayşe Örnek" aynı sayılır; "Ayse" ile
 * "Ayşe" farklıdır (harf değişikliği tahmin edilmez). Boşsa null.
 */
export function normalizeName(raw: string | undefined | null): string | null {
	const s = (raw ?? '').normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('tr-TR');
	return s ? s : null;
}

export type CustomerKey = { kind: 'email'; value: string } | { kind: 'phone'; value: string };

/** Billing doluysa billing, değilse shipping (CLAUDE.md). Shopier'de billingInfo hep boş geliyor. */
export function pickContactInfo(order: ShopierOrder): Partial<ShopierContactInfo> {
	const billing = order.billingInfo ?? {};
	const billingFilled = Boolean(billing.firstName?.trim() || billing.lastName?.trim() || billing.email?.trim() || billing.address?.trim());
	return billingFilled ? billing : order.shippingInfo;
}

/** Tekilleştirme anahtarı: e-posta, yoksa telefon, ikisi de yoksa null. */
export function customerKey(info: Partial<ShopierContactInfo>): CustomerKey | null {
	const email = normalizeEmail(info.email);
	if (email) return { kind: 'email', value: email };
	const phone = normalizePhone(info.phone);
	if (phone) return { kind: 'phone', value: phone };
	return null;
}

/** KV anahtarı: contact:<anahtar> (CLAUDE.md). */
export function contactKvKey(key: CustomerKey): string {
	return `contact:${key.value}`;
}

export interface ParasutContactAttributes {
	name: string;
	account_type: 'customer';
	contact_type: 'person';
	email?: string;
	phone?: string;
	address?: string;
	city?: string;
	district?: string;
	postal_code?: string;
	country?: string;
	tax_number?: string;
}

const clean = (v: string | undefined): string | undefined => {
	const t = v?.trim();
	return t ? t : undefined;
};

/** Shopier'den gelmeyen alanlar için wrangler var'larından gelen varsayılanlar. */
export interface ContactDefaults {
	/** DEFAULT_TAX_NUMBER */
	taxNumber?: string;
	/** DEFAULT_CITY: yalnızca il ve ilçe İKİSİ DE boşsa uygulanır. */
	city?: string;
	/** DEFAULT_DISTRICT: yalnızca il ve ilçe İKİSİ DE boşsa uygulanır. */
	district?: string;
}

/**
 * Paraşüt contact attributes. Boş alanlar gönderilmez.
 * - TCKN Shopier'den gelmezse defaults.taxNumber yazılır.
 * - İl ve ilçe ikisi de boşsa defaults.city / defaults.district yazılır. Biri
 *   doluysa varsayılan uygulanmaz (ör. "Ankara / Beyoğlu" gibi tutarsız kayıt olmasın).
 *
 * contact_type her zaman "person": CLAUDE.md'ye göre kurumsal alıcı için vergi
 * no + unvan gerekir; Shopier siparişinde vergi no alanı yok. shippingInfo.company
 * içeriği teyit edilmediği için Paraşüt'e gönderilmiyor.
 */
export function toParasutContact(info: Partial<ShopierContactInfo>, defaults: ContactDefaults = {}): ParasutContactAttributes | null {
	const name = [clean(info.firstName), clean(info.lastName)].filter(Boolean).join(' ');
	if (!name) return null;
	const attrs: ParasutContactAttributes = { name, account_type: 'customer', contact_type: 'person' };
	const email = normalizeEmail(info.email);
	if (email) attrs.email = email;
	let city = clean(info.city);
	let district = clean(info.district);
	if (!city && !district) {
		city = clean(defaults.city);
		district = clean(defaults.district);
	}
	const optional: Array<[keyof ParasutContactAttributes, string | undefined]> = [
		['phone', clean(info.phone)],
		['address', clean(info.address)],
		['city', city],
		['district', district],
		['postal_code', clean(info.postcode)],
		['country', clean(info.country)],
		['tax_number', clean(info.nationalId) ?? clean(defaults.taxNumber)],
	];
	for (const [k, v] of optional) if (v) (attrs as unknown as Record<string, string>)[k] = v;
	return attrs;
}
