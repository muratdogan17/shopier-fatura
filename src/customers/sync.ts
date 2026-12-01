import type { HttpMethod, RequestOptions } from '../parasut/client';
import type { ShopierOrder } from '../shopier/types';
import {
	contactKvKey,
	customerKey,
	normalizeEmail,
	normalizeName,
	normalizePhone,
	pickContactInfo,
	toParasutContact,
	type ContactDefaults,
	type CustomerKey,
} from './normalize';

/** KVNamespace'in kullandığımız alt kümesi. */
export interface KvLike {
	get(key: string): Promise<string | null>;
	put(key: string, value: string): Promise<void>;
	delete(key: string): Promise<void>;
}

export interface ParasutRequester {
	request<T>(method: HttpMethod, path: string, opts?: RequestOptions): Promise<T>;
}

/** KV: order:<id>. Fatura alanları invoices/create.ts'te (InvoiceRecordFields). */
export interface OrderRecord {
	contactId: string;
	contactAt: string;
}

/**
 * Ad soyadı tutan aday müşterinin, kişisel veri içermeyen karşılaştırma özeti.
 * Panelde karar verirken yardımcı olur; değerlerin kendisi saklanmaz.
 */
export interface NameCandidate {
	contactId: string;
	/** Adayın e-postası: boş mu, siparişteki e-postadan farklı mı. */
	email: 'empty' | 'different';
	/** Telefonun son 10 hanesi: aynı, farklı, adayda boş ya da siparişte yok. */
	phone: 'same' | 'different' | 'empty' | 'unknown';
}

/**
 * KV: review:<siparişId>. E-postayla bulunamayan ama Paraşüt'te ad soyadı tam
 * tutan müşteri(ler) varsa sipariş beklemeye alınır; karar panelden verilir.
 */
export interface ContactReview {
	orderId: string;
	orderDate: string;
	total: string;
	candidates: NameCandidate[];
	at: string;
	decision?: { kind: 'link'; contactId: string } | { kind: 'create' };
}

export const reviewKvKey = (orderId: string) => `review:${orderId}`;

export type ContactOutcome =
	| { orderId: string; action: 'already_done'; contactId: string }
	| { orderId: string; action: 'skipped'; reason: 'not_paid' | 'no_customer_key' | 'no_name' | 'marked_invoiced' }
	| { orderId: string; action: 'linked'; contactId: string; via: 'kv' | 'search' | 'run' | 'review' }
	| { orderId: string; action: 'created'; contactId: string }
	| { orderId: string; action: 'would_link'; contactId: string; via: 'kv' | 'search' | 'run' | 'review' }
	| { orderId: string; action: 'would_create' }
	| { orderId: string; action: 'needs_review'; candidates: string[] }
	| { orderId: string; action: 'would_review'; candidates: string[] }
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
	attributes?: { email?: string | null; name?: string | null; phone?: string | null };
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

const last10 = (digits: string | null): string | null => (digits && digits.length >= 10 ? digits.slice(-10) : null);

/**
 * Paraşüt'te ad soyadla arar ve yalnızca tam eşleşenleri (büyük/küçük harf ve
 * boşluk farkı hariç) döner. Filtrenin tam/kısmi eşleşmesi dokümanda yok.
 */
async function searchContactsByName(parasut: ParasutRequester, name: string, orderPhone: string | null): Promise<NameCandidate[]> {
	const wanted = normalizeName(name);
	if (!wanted) return [];
	const res = await parasut.request<{ data?: JsonApiContact[] }>('GET', '/contacts', {
		query: { 'filter[name]': name.trim(), 'filter[account_type]': 'customer', 'page[size]': '25', sort: 'id' },
	});
	const ours = last10(orderPhone);
	return (res.data ?? [])
		.filter((c) => normalizeName(c.attributes?.name) === wanted)
		.map((c) => {
			const theirs = last10((c.attributes?.phone ?? '').replace(/\D/g, '') || null);
			return {
				contactId: String(c.id),
				email: normalizeEmail(c.attributes?.email) ? 'different' : 'empty',
				phone: !ours ? 'unknown' : !theirs ? 'empty' : theirs === ours ? 'same' : 'different',
			};
		});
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

export async function readReview(kv: KvLike, orderId: string): Promise<ContactReview | null> {
	const raw = await kv.get(reviewKvKey(orderId));
	return raw ? (JSON.parse(raw) as ContactReview) : null;
}

/**
 * Faz 1a: siparişin müşterisini Paraşüt'te bul ya da oluştur.
 *
 * Sıra: çalıştırma önbelleği → KV → e-postayla arama → (panelde verilmiş karar)
 * → ad soyadla arama → oluştur. Ad soyadı tam tutan müşteri varsa yeni kayıt
 * AÇILMAZ; sipariş review:<id> ile beklemeye alınır ve karar panelden verilir
 * (adaşlar yanlış kişiye fatura kesilmesine yol açmasın).
 * Kişisel veri dönmez ve loglanmaz; sonuç yalnızca sipariş/contact ID'leri içerir.
 */
export async function syncOrderContact(order: ShopierOrder, ctx: SyncContext): Promise<ContactOutcome> {
	const orderId = order.id;
	try {
		const existing = await ctx.kv.get(orderKvKey(orderId));
		if (existing) {
			const record = JSON.parse(existing) as Partial<OrderRecord> & { markedInvoice?: unknown };
			if (record.contactId) return { orderId, action: 'already_done', contactId: record.contactId };
			// Faturası elle işaretlenmiş, müşterisi hiç aktarılmamış sipariş: müşteri açmaya gerek yok.
			if (record.markedInvoice) return { orderId, action: 'skipped', reason: 'marked_invoiced' };
		}

		if (order.paymentStatus !== 'paid') return { orderId, action: 'skipped', reason: 'not_paid' };

		const info = pickContactInfo(order);
		const key = customerKey(info);
		if (!key) return { orderId, action: 'skipped', reason: 'no_customer_key' };
		const attributes = toParasutContact(info, ctx.contactDefaults);
		if (!attributes) return { orderId, action: 'skipped', reason: 'no_name' };

		const kvKey = contactKvKey(key);
		let resolved: { contactId: string; via: 'kv' | 'search' | 'run' | 'review' } | null = await resolveExisting(key, ctx);

		let skipNameCheck = false;
		if (!resolved) {
			const review = await readReview(ctx.kv, orderId);
			if (review?.decision?.kind === 'link') resolved = { contactId: review.decision.contactId, via: 'review' };
			else if (review?.decision?.kind === 'create') skipNameCheck = true;
			else if (review) {
				// Karar bekleniyor: Paraşüt'e tekrar sormadan beklemede kalır.
				const ids = review.candidates.map((c) => c.contactId);
				return ctx.dryRun ? { orderId, action: 'would_review', candidates: ids } : { orderId, action: 'needs_review', candidates: ids };
			}
		}

		if (!resolved && !skipNameCheck) {
			const candidates = await searchContactsByName(ctx.parasut, attributes.name, normalizePhone(info.phone));
			if (candidates.length > 0) {
				const ids = candidates.map((c) => c.contactId);
				if (ctx.dryRun) return { orderId, action: 'would_review', candidates: ids };
				const review: ContactReview = {
					orderId,
					orderDate: order.dateCreated.slice(0, 10),
					total: order.totals.total,
					candidates,
					at: (ctx.now?.() ?? new Date()).toISOString(),
				};
				await ctx.kv.put(reviewKvKey(orderId), JSON.stringify(review));
				return { orderId, action: 'needs_review', candidates: ids };
			}
		}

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
		// Panelde "bu müşteriye bağla" denince bu e-posta/telefonun sonraki siparişleri de oraya gider.
		if (resolved?.via !== 'kv') await ctx.kv.put(kvKey, contactId);
		const record: OrderRecord = { contactId, contactAt: (ctx.now?.() ?? new Date()).toISOString() };
		await ctx.kv.put(orderKvKey(orderId), JSON.stringify({ ...(existing ? JSON.parse(existing) : {}), ...record }));
		if (resolved?.via === 'review' || skipNameCheck) await ctx.kv.delete(reviewKvKey(orderId));
		return outcome;
	} catch (err) {
		return { orderId, action: 'error', error: err instanceof Error ? `${err.name}: ${err.message}` : String(err) };
	}
}
