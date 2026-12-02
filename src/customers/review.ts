/**
 * Panel → "Müşteri onayı": ad soyadı Paraşüt'teki bir müşteriyle tutan ama
 * e-postası tutmayan siparişler için karar (mevcut müşteriye bağla ya da yeni
 * oluştur). Karar review:<id> kaydına yazılır, ardından 1a o sipariş için
 * hemen çalıştırılır.
 */
import { parseShopierOrder } from '../shopier/types';
import type { ContactDefaults } from './normalize';
import { orderKvKey, readReview, reviewKvKey, syncOrderContact, type ContactOutcome, type ContactReview, type KvLike, type ParasutRequester } from './sync';

type ListableKv = KvLike & Pick<KVNamespace, 'list'>;

/** Karar bekleyen siparişler (eskiden yeniye). Müşterisi başka yoldan bağlanmış eski kayıtlar silinir. */
export async function listPendingReviews(kv: ListableKv): Promise<ContactReview[]> {
	const out: ContactReview[] = [];
	let cursor: string | undefined;
	do {
		const page = await kv.list({ prefix: 'review:', cursor });
		for (const key of page.keys) {
			const raw = await kv.get(key.name);
			if (!raw) continue;
			const review = JSON.parse(raw) as ContactReview;
			const order = await kv.get(orderKvKey(review.orderId));
			if (order && (JSON.parse(order) as { contactId?: string }).contactId) {
				await kv.delete(key.name);
				continue;
			}
			out.push(review);
		}
		cursor = page.list_complete ? undefined : page.cursor;
	} while (cursor);
	return out.sort((a, b) => a.orderDate.localeCompare(b.orderDate) || a.orderId.localeCompare(b.orderId));
}

export type ReviewDecision = { kind: 'link'; contactId: string } | { kind: 'create' };

export type DecideResult = { ok: true; outcome: ContactOutcome } | { ok: false; error: string };

export interface DecideDeps {
	kv: KvLike;
	parasut: ParasutRequester;
	/** Siparişin günü (TR yerel YYYY-MM-DD) verilir; o günün siparişleri istenir. */
	listOrders: (orderDate: string) => Promise<unknown[]>;
	contactDefaults?: ContactDefaults;
	now?: () => Date;
}

export async function decideReview(orderId: string, decision: ReviewDecision, deps: DecideDeps): Promise<DecideResult> {
	const review = await readReview(deps.kv, orderId);
	if (!review) return { ok: false, error: 'Bu sipariş için bekleyen müşteri onayı yok.' };
	if (decision.kind === 'link' && !review.candidates.some((c) => c.contactId === decision.contactId)) {
		return { ok: false, error: 'Seçilen müşteri bu siparişin adaylarından biri değil.' };
	}

	const raw = (await deps.listOrders(review.orderDate)).find((r) => String((r as { id?: unknown })?.id) === orderId);
	const parsed = raw ? parseShopierOrder(raw) : null;
	if (!parsed?.ok) return { ok: false, error: "Sipariş Shopier'de bulunamadı ya da okunamadı." };

	await deps.kv.put(reviewKvKey(orderId), JSON.stringify({ ...review, decision }));
	const outcome = await syncOrderContact(parsed.order, {
		kv: deps.kv,
		parasut: deps.parasut,
		dryRun: false,
		contactDefaults: deps.contactDefaults,
		now: deps.now,
	});
	return { ok: true, outcome };
}
