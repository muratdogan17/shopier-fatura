import { isIsoDate } from '../dates';
import type { ContactDefaults } from '../customers/normalize';
import { type ContactOutcome, type KvLike, type ParasutRequester, syncOrderContact } from '../customers/sync';
import { parseShopierOrder, type ShopierOrder } from '../shopier/types';

export const MAX_ORDERS_PER_RUN = 15;

export interface BackfillParams {
	since: string;
	limit: number;
	dryRun: boolean;
}

export interface BackfillDeps {
	listOrders: () => Promise<unknown[]>;
	kv: KvLike;
	parasut: ParasutRequester;
	contactDefaults?: ContactDefaults;
}

export interface BackfillResult {
	params: BackfillParams;
	matched: number;
	remaining: number;
	outcomes: Array<ContactOutcome & { date: string }>;
}

/** ?since=YYYY-MM-DD&limit=N doğrulaması. */
export function parseBackfillParams(input: URLSearchParams, dryRun: boolean): BackfillParams | { error: string } {
	const since = input.get('since') ?? '';
	if (!isIsoDate(since)) return { error: 'since=YYYY-MM-DD gerekli' };
	const rawLimit = input.get('limit');
	const limit = rawLimit === null ? MAX_ORDERS_PER_RUN : Number(rawLimit);
	if (!Number.isInteger(limit) || limit < 1 || limit > MAX_ORDERS_PER_RUN) {
		return { error: `limit 1–${MAX_ORDERS_PER_RUN} arası olmalı` };
	}
	return { since, limit, dryRun };
}

/**
 * since tarihinden (TR yerel tarihi, dateCreated'ın ilk 10 karakteri) itibaren
 * siparişleri eskiden yeniye sırayla işler. Bir çalıştırmada en fazla `limit`
 * sipariş işlenir (Workers Free: istek başına 50 dış alt istek). Zaten
 * işlenmiş siparişler limitten düşülmez, bu yüzden tekrar çalıştırmak kaldığı
 * yerden devam eder.
 */
export async function runBackfill(params: BackfillParams, deps: BackfillDeps): Promise<BackfillResult> {
	const raw = await deps.listOrders();
	const candidates: Array<{ raw: unknown; id: string; date: string }> = [];
	for (const r of raw) {
		const o = r as Partial<ShopierOrder>;
		const date = typeof o?.dateCreated === 'string' ? o.dateCreated : '';
		if (date.slice(0, 10) >= params.since) candidates.push({ raw: r, id: String(o?.id ?? '?'), date });
	}
	candidates.sort((a, b) => a.date.localeCompare(b.date));

	const runCache = new Map<string, string>();
	const outcomes: BackfillResult['outcomes'] = [];
	let processed = 0;
	let remaining = 0;

	for (const c of candidates) {
		const parsed = parseShopierOrder(c.raw);
		const date = c.date.slice(0, 10);
		if (!parsed.ok) {
			outcomes.push({ orderId: c.id, action: 'error', error: `Beklenmeyen sipariş şekli: ${parsed.error}`, date });
			continue;
		}
		const already = await deps.kv.get(`order:${parsed.order.id}`);
		if (!already && processed >= params.limit) {
			remaining++;
			continue;
		}
		const outcome = await syncOrderContact(parsed.order, {
			kv: deps.kv,
			parasut: deps.parasut,
			dryRun: params.dryRun,
			runCache,
			contactDefaults: deps.contactDefaults,
		});
		if (outcome.action !== 'already_done') processed++;
		outcomes.push({ ...outcome, date });
	}

	return { params, matched: candidates.length, remaining, outcomes };
}

