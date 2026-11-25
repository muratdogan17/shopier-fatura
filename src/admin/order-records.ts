import type { OrderRecord } from '../customers/sync';

/** KV'deki order:<id> kayıtlarından contact ID'lerini toplar. */
export async function contactIdsFromOrderRecords(kv: KVNamespace): Promise<string[]> {
	const ids: string[] = [];
	let cursor: string | undefined;
	do {
		const page = await kv.list({ prefix: 'order:', cursor });
		for (const key of page.keys) {
			const raw = await kv.get(key.name);
			if (!raw) continue;
			const record = JSON.parse(raw) as Partial<OrderRecord>;
			if (typeof record.contactId === 'string') ids.push(record.contactId);
		}
		cursor = page.list_complete ? undefined : page.cursor;
	} while (cursor);
	return [...new Set(ids)];
}

/** İşlenmiş sipariş sayısı (yalnızca anahtar listesi; değer okunmaz). */
export async function countOrderRecords(kv: KVNamespace): Promise<number> {
	let count = 0;
	let cursor: string | undefined;
	do {
		const page = await kv.list({ prefix: 'order:', cursor });
		count += page.keys.length;
		cursor = page.list_complete ? undefined : page.cursor;
	} while (cursor);
	return count;
}
