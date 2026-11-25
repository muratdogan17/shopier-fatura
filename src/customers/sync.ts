import type { HttpMethod, RequestOptions } from '../parasut/client';
import type { ShopierOrder } from '../shopier/types';
import { contactKvKey, customerKey, normalizeEmail, pickContactInfo, toParasutContact, type ContactDefaults, type CustomerKey } from './normalize';

/** KVNamespace'in kullandığımız alt kümesi. */
export interface KvLike {
	get(key: string): Promise<string | null>;
	put(key: string, value: string): Promise<void>;
}

export interface ParasutRequester {
	request<T>(method: HttpMethod, path: string, opts?: RequestOptions): Promise<T>;
}

/** KV: order:<id>. Faz 1b'de fatura alanları eklenecek. */
export interface OrderRecord {
	contactId: string;
	contactAt: string;
}

export type ContactOutcome =
	| { orderId: string; action: 'already_done'; contactId: string }
	| { orderId: string; action: 'skipped'; reason: 'not_paid' | 'no_customer_key' | 'no_name' }
	| { orderId: string; action: 'linked'; contactId: string; via: 'kv' | 'search' | 'run' }
	| { orderId: string; action: 'created'; contactId: string }
	| { orderId: string; action: 'would_link'; contactId: string; via: 'kv' | 'search' | 'run' }
	| { orderId: string; action: 'would_create' }
	| { orderId: string; action: 'error'; error: string };

export interface SyncContext {
	kv: KvLike;
	parasut: ParasutRequester;
	dryRun: boolean;
	now?: () => Date;
	/**
	 * Aynı çalıştırmada aynı müşteriye ait ikinci sipariş KV'nin eventual
	 * consistency'sine takılmasın diye çalıştırma içi önbellek.
	 */
	runCache?: Map<string, string>;
	/** Yeni müşterilerde boş alanlar için varsayılanlar (DEFAULT_TAX_NUMBER, DEFAULT_CITY, DEFAULT_DISTRICT). */
	contactDefaults?: ContactDefaults;
}

interface JsonApiContact {
	id: string;
	attributes?: { email?: string | null };
}

export const orderKvKey = (orderId: string) => `order:${orderId}`;

/** Deneme modunda henüz oluşturulmamış müşteri için yer tutucu ID. */
export const DRY_RUN_NEW_CONTACT = '(yeni)';

/** Paraşüt'te e-postayla arar; filtre kısmi eşleşebileceği için sonuçları tam eşleşmeye göre süzer. */
async function searchContactByEmail(parasut: ParasutRequester, email: string): Promise<string | null> {
	const res = await parasut.request<{ data?: JsonApiContact[] }>('GET', '/contacts', {
		query: { 'filter[email]': email, 'filter[account_type]': 'customer', 'page[size]': '25', sort: 'id' },
	});
	const match = (res.data ?? []).find((c) => normalizeEmail(c.attributes?.email) === email);
	return match?.id ?? null;
}

async function resolveExisting(key: CustomerKey, ctx: SyncContext): Promise<{ contactId: string; via: 'kv' | 'search' | 'run' } | null> {
	const kvKey = contactKvKey(key);
	const fromRun = ctx.runCache?.get(kvKey);
	if (fromRun) return { contactId: fromRun, via: 'run' };

	const fromKv = await ctx.kv.get(kvKey);
	if (fromKv) return { contactId: fromKv, via: 'kv' };

	// Paraşüt'te telefonla arama yok (filter[phone] yok); telefon anahtarında yalnızca KV'ye bakılır.
	if (key.kind === 'email') {
		const found = await searchContactByEmail(ctx.parasut, key.value);
		if (found) return { contactId: found, via: 'search' };
	}
	return null;
}

/**
 * Faz 1a: siparişin müşterisini Paraşüt'te bul ya da oluştur.
 * Kişisel veri dönmez ve loglanmaz; sonuç yalnızca sipariş/contact ID'leri içerir.
 */
export async function syncOrderContact(order: ShopierOrder, ctx: SyncContext): Promise<ContactOutcome> {
	const orderId = order.id;
	try {
		const existing = await ctx.kv.get(orderKvKey(orderId));
		if (existing) {
			const record = JSON.parse(existing) as OrderRecord;
			return { orderId, action: 'already_done', contactId: record.contactId };
		}

		if (order.paymentStatus !== 'paid') return { orderId, action: 'skipped', reason: 'not_paid' };

		const info = pickContactInfo(order);
		const key = customerKey(info);
		if (!key) return { orderId, action: 'skipped', reason: 'no_customer_key' };
		const attributes = toParasutContact(info, ctx.contactDefaults);
		if (!attributes) return { orderId, action: 'skipped', reason: 'no_name' };

		const kvKey = contactKvKey(key);
		const resolved = await resolveExisting(key, ctx);

		if (ctx.dryRun) {
			if (resolved) return { orderId, action: 'would_link', ...resolved };
			// Aynı çalıştırmada aynı müşterinin sonraki siparişi "oluşturulacak" değil "bağlanacak" görünsün.
			ctx.runCache?.set(kvKey, DRY_RUN_NEW_CONTACT);
			return { orderId, action: 'would_create' };
		}

		let contactId: string;
		let outcome: ContactOutcome;
		if (resolved) {
			contactId = resolved.contactId;
			outcome = { orderId, action: 'linked', ...resolved };
		} else {
			const created = await ctx.parasut.request<{ data: { id: string } }>('POST', '/contacts', {
				body: { data: { type: 'contacts', attributes } },
			});
			contactId = created.data.id;
			outcome = { orderId, action: 'created', contactId };
		}

		ctx.runCache?.set(kvKey, contactId);
		if (resolved?.via !== 'kv') await ctx.kv.put(kvKey, contactId);
		const record: OrderRecord = { contactId, contactAt: (ctx.now?.() ?? new Date()).toISOString() };
		await ctx.kv.put(orderKvKey(orderId), JSON.stringify(record));
		return outcome;
	} catch (err) {
		return { orderId, action: 'error', error: err instanceof Error ? `${err.name}: ${err.message}` : String(err) };
	}
}
