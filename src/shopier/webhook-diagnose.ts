/**
 * Webhook Aşama 1 (teşhis). İmza encoding'i ve payload şekli TEYİT EDİLMEDİ;
 * bu modül hiçbir varsayımla işlem yapmaz, yalnızca hangi olasılığın tuttuğunu
 * kişisel veri ve imza/token değeri olmadan raporlar. Sonuçlar loglanır.
 */
import { timingSafeEqualString } from '../security';

const encoder = new TextEncoder();

/** HMAC anahtarının token'dan nasıl türetildiği (hangisi doğruysa o). */
export type KeyForm = 'utf8' | 'hex-decoded' | 'base64-decoded';
/** İmzanın yazım biçimi. */
export type SignatureEncoding = 'hex' | 'base64' | 'base64url';

export interface SignatureCheck {
	tokenConfigured: boolean;
	signaturePresent: boolean;
	/** "sha256=" gibi bir önek vardı ve karşılaştırmadan önce atıldı. */
	prefixStripped: boolean;
	/** Tutan kombinasyonlar (ör. "utf8/hex"); boşsa hiçbiri tutmadı. */
	matches: string[];
}

function toHex(bytes: Uint8Array): string {
	return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function toBase64(bytes: Uint8Array): string {
	let bin = '';
	for (const b of bytes) bin += String.fromCharCode(b);
	return btoa(bin);
}

function keyCandidates(token: string): Array<[KeyForm, Uint8Array]> {
	const out: Array<[KeyForm, Uint8Array]> = [['utf8', encoder.encode(token)]];
	if (/^(?:[0-9a-f]{2})+$/i.test(token)) {
		out.push(['hex-decoded', Uint8Array.from(token.match(/../g)!.map((h) => parseInt(h, 16)))]);
	}
	if (/^[A-Za-z0-9+/]+={0,2}$/.test(token) && token.length % 4 === 0) {
		try {
			out.push(['base64-decoded', Uint8Array.from(atob(token), (c) => c.charCodeAt(0))]);
		} catch {
			/* geçerli base64 değil */
		}
	}
	return out;
}

async function hmacSha256(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
	const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
	return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}

/**
 * Ham gövde üzerinden HMAC-SHA256'yı olası anahtar biçimleri ve imza
 * encoding'leriyle hesaplayıp header'daki imzayla constant-time karşılaştırır.
 */
export async function checkSignatureVariants(rawBody: Uint8Array, signatureHeader: string | null, token: string | undefined): Promise<SignatureCheck> {
	const result: SignatureCheck = { tokenConfigured: !!token, signaturePresent: !!signatureHeader, prefixStripped: false, matches: [] };
	if (!token || !signatureHeader) return result;

	let sig = signatureHeader.trim();
	const prefixed = /^[a-z0-9-]+=(.+)$/i.exec(sig);
	if (prefixed && !/^[A-Za-z0-9+/]+=*$/.test(sig)) {
		sig = prefixed[1];
		result.prefixStripped = true;
	}

	for (const [form, key] of keyCandidates(token)) {
		const mac = await hmacSha256(key, rawBody);
		const hex = toHex(mac);
		const b64 = toBase64(mac);
		const variants: Array<[SignatureEncoding, string, string]> = [
			['hex', hex, sig.toLowerCase()],
			['base64', b64, sig],
			['base64url', b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''), sig.replace(/=+$/, '')],
		];
		for (const [enc, expected, actual] of variants) {
			if (await timingSafeEqualString(expected, actual)) result.matches.push(`${form}/${enc}`);
		}
	}
	return result;
}

const ID_KEY = /^(id|orderId|order_id)$/i;

/**
 * Gövdede sipariş ID'si olabilecek alanlar: anahtarı id/orderId/order_id olan
 * ve değeri yalnızca rakamlardan oluşan alanlar (derinlik ≤ 3). Değerler
 * yalnızca Shopier'e sorulmak için döner; loga yalnızca yol yazılır.
 */
export function findOrderIdCandidates(body: unknown): Array<{ path: string; value: string }> {
	const out: Array<{ path: string; value: string }> = [];
	const walk = (v: unknown, path: string, depth: number) => {
		if (depth > 3 || v === null || typeof v !== 'object' || Array.isArray(v)) return;
		for (const [k, child] of Object.entries(v)) {
			const p = path ? `${path}.${k}` : k;
			if (ID_KEY.test(k) && (typeof child === 'string' || typeof child === 'number') && /^\d{1,20}$/.test(String(child))) {
				out.push({ path: p, value: String(child) });
			} else {
				walk(child, p, depth + 1);
			}
		}
	};
	walk(body, '', 0);
	return out;
}

export interface OrderProbe {
	path: string;
	/** GET /orders/{id} HTTP durumu (ağ hatasında null). */
	status: number | null;
	/** Dönen siparişin id'si sorulanla aynı mı. */
	idMatches?: boolean;
	/** Dönen gövde parseShopierOrder'dan geçti mi. */
	parsed?: boolean;
	error?: string;
}

export interface WebhookDiagnosisDeps {
	token: string | undefined;
	/** GET /orders/{id}; ShopierApiError ile HTTP durumunu taşır. */
	getOrder: (id: string) => Promise<unknown>;
	parseOrder: (raw: unknown) => { ok: boolean };
}

export interface WebhookDiagnosis {
	signature: SignatureCheck;
	orderIdPaths: string[];
	/** Yalnızca imza tuttuysa Shopier'e sorulur (sahte isteklerle API kotası harcanmasın). */
	probes: OrderProbe[] | 'skipped_signature_mismatch' | 'skipped_not_json';
}

export const MAX_ORDER_PROBES = 3;

export async function diagnoseWebhook(rawBody: Uint8Array, headers: Headers, deps: WebhookDiagnosisDeps): Promise<WebhookDiagnosis> {
	const signature = await checkSignatureVariants(rawBody, headers.get('Shopier-Signature'), deps.token);

	let body: unknown;
	try {
		body = JSON.parse(new TextDecoder().decode(rawBody));
	} catch {
		return { signature, orderIdPaths: [], probes: 'skipped_not_json' };
	}
	const candidates = findOrderIdCandidates(body);
	const orderIdPaths = candidates.map((c) => c.path);
	if (signature.matches.length === 0) return { signature, orderIdPaths, probes: 'skipped_signature_mismatch' };

	const probes: OrderProbe[] = [];
	const seen = new Set<string>();
	for (const c of candidates) {
		if (probes.length >= MAX_ORDER_PROBES) break;
		if (seen.has(c.value)) {
			probes.push({ path: c.path, status: null, error: 'same_value_as_previous' });
			continue;
		}
		seen.add(c.value);
		try {
			const raw = await deps.getOrder(c.value);
			const returnedId = (raw as { id?: unknown } | null)?.id;
			probes.push({ path: c.path, status: 200, idMatches: String(returnedId) === c.value, parsed: deps.parseOrder(raw).ok });
		} catch (err) {
			const status = (err as { status?: unknown })?.status;
			probes.push({ path: c.path, status: typeof status === 'number' ? status : null, error: err instanceof Error ? err.name : 'unknown' });
		}
	}
	return { signature, orderIdPaths, probes };
}
