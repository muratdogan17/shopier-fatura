import { displayName } from '../admin/names';
import type { ContactDefaults } from './normalize';
import type { ParasutRequester } from './sync';

/**
 * Mevcut Paraşüt müşterilerinde eksik alanları varsayılanlarla tamamlar
 * (kararlar 2026-11-24): TCKN/VKN boşsa DEFAULT_TAX_NUMBER; il ve ilçe İKİSİ DE
 * boşsa DEFAULT_CITY / DEFAULT_DISTRICT. Dolu alanlara asla dokunulmaz.
 *
 * PUT /contacts/{id}'nin gönderilmeyen alanları silip silmediği dokümanda
 * yazmıyor; bu yüzden mevcut kaydın tüm yazılabilir alanları geri gönderilir.
 */
const WRITABLE_CONTACT_ATTRIBUTES = [
	'email',
	'name',
	'short_name',
	'contact_type',
	'tax_office',
	'tax_number',
	'district',
	'postal_code',
	'city',
	'country',
	'address',
	'phone',
	'fax',
	'is_abroad',
	'archived',
	'iban',
	'account_type',
	'untrackable',
	'invoicing_preferences',
] as const;

export type FillField = 'tax_number' | 'city' | 'district';

interface ContactResource {
	id: string;
	attributes?: Record<string, unknown>;
	relationships?: {
		category?: { data?: unknown };
		contact_people?: { data?: unknown };
	};
}

export type FillOutcome =
	| { contactId: string; action: 'will_update' | 'updated'; fields: FillField[] }
	| { contactId: string; action: 'skip_complete' }
	| { contactId: string; action: 'skip_has_relationships'; detail: string; fields: FillField[] }
	| { contactId: string; action: 'not_selected' }
	| { contactId: string; action: 'error'; error: string };

const isEmpty = (v: unknown) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');

/** Hangi alanların hangi değerle doldurulacağı (yalnızca boş olanlar). */
export function missingDefaults(attrs: Record<string, unknown>, defaults: ContactDefaults): Partial<Record<FillField, string>> {
	const out: Partial<Record<FillField, string>> = {};
	if (isEmpty(attrs.tax_number) && defaults.taxNumber?.trim()) out.tax_number = defaults.taxNumber.trim();
	if (isEmpty(attrs.city) && isEmpty(attrs.district) && defaults.city?.trim() && defaults.district?.trim()) {
		out.city = defaults.city.trim();
		out.district = defaults.district.trim();
	}
	return out;
}

/**
 * Kategori ya da yetkili kişi bağlı kayıtlarda PUT'un bu ilişkileri silip
 * silmeyeceği bilinmiyor; bu kayıtlara dokunulmaz. İlişki bilgisi yanıtta
 * yoksa da (belirsiz) dokunulmaz.
 */
function relationshipRisk(c: ContactResource): string | null {
	const cat = c.relationships?.category;
	const people = c.relationships?.contact_people;
	if (!cat || !('data' in cat) || !people || !('data' in people)) return 'ilişki bilgisi okunamadı';
	if (cat.data) return 'kategori bağlı';
	if (Array.isArray(people.data) && people.data.length > 0) return 'yetkili kişi bağlı';
	return null;
}

export interface FillParams {
	apply: boolean;
	/** Yalnızca bu contact güncellenir (ilk deneme için). Boşsa hepsi. */
	only?: string;
}

/** Sonuçlar yalnızca contact ID'si ve alan adlarını içerir; hiçbir alan değeri dönmez. */
export async function fillMissingContactDefaults(
	contactIds: string[],
	defaults: ContactDefaults,
	parasut: ParasutRequester,
	params: FillParams,
	/** Panel için contact ID → ad. Sonuçlara (loglanıyor) girmez, ayrı tutulur. */
	nameSink?: Map<string, string>,
): Promise<FillOutcome[]> {
	const out: FillOutcome[] = [];
	for (const contactId of [...new Set(contactIds)].sort()) {
		if (params.apply && params.only && params.only !== contactId) {
			out.push({ contactId, action: 'not_selected' });
			continue;
		}
		try {
			const res = await parasut.request<{ data: ContactResource }>('GET', `/contacts/${contactId}`, {
				query: { include: 'category,contact_people' },
			});
			const contact = res.data;
			const attrs = contact.attributes ?? {};
			const name = displayName(typeof attrs.name === 'string' ? attrs.name : null);
			if (name) nameSink?.set(contactId, name);
			const fill = missingDefaults(attrs, defaults);
			const fields = Object.keys(fill) as FillField[];

			if (!fields.length) {
				out.push({ contactId, action: 'skip_complete' });
				continue;
			}
			const risk = relationshipRisk(contact);
			if (risk) {
				out.push({ contactId, action: 'skip_has_relationships', detail: risk, fields });
				continue;
			}
			if (!params.apply) {
				out.push({ contactId, action: 'will_update', fields });
				continue;
			}

			const attributes: Record<string, unknown> = {};
			for (const key of WRITABLE_CONTACT_ATTRIBUTES) {
				if (attrs[key] !== undefined && attrs[key] !== null) attributes[key] = attrs[key];
			}
			Object.assign(attributes, fill);

			await parasut.request('PUT', `/contacts/${contactId}`, {
				body: { data: { id: contactId, type: 'contacts', attributes } },
			});
			out.push({ contactId, action: 'updated', fields });
		} catch (err) {
			out.push({ contactId, action: 'error', error: err instanceof Error ? `${err.name}: ${err.message}` : String(err) });
		}
	}
	return out;
}

/**
 * KV: defaults-ok → bilgileri tam bulunmuş (ya da varsayılanlarla tamamlanmış)
 * contact ID'leri. Panel sonraki açılışlarda bunları Paraşüt'e sormaz (her
 * müşteri kartı ayrı istek; Temel paket 10 istek/10 sn). Tek anahtar: KV
 * günlük yazma sınırı. Paraşüt'te elle alan silinirse "tümünü yeniden kontrol
 * et" ile görülür.
 */
export const DEFAULTS_OK_KEY = 'defaults-ok';

type SimpleKv = { get(key: string): Promise<string | null>; put(key: string, value: string): Promise<void> };

export async function readCompleteContacts(kv: SimpleKv): Promise<Set<string>> {
	const raw = await kv.get(DEFAULTS_OK_KEY);
	if (!raw) return new Set();
	try {
		const list = JSON.parse(raw);
		return new Set(Array.isArray(list) ? list.map(String) : []);
	} catch {
		return new Set();
	}
}

/** Sonuçlarda tam çıkan / güncellenen müşterileri listeye ekler; yeni yoksa yazmaz. */
export async function rememberCompleteContacts(kv: SimpleKv, known: Set<string>, outcomes: FillOutcome[]): Promise<number> {
	const next = new Set(known);
	for (const o of outcomes) if (o.action === 'skip_complete' || o.action === 'updated') next.add(o.contactId);
	const added = next.size - known.size;
	if (added > 0) await kv.put(DEFAULTS_OK_KEY, JSON.stringify([...next].sort()));
	return added;
}
