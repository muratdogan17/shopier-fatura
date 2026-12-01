import { PARASUT_API_BASE, RATE_LIMIT, REQUEST_BUDGET_MS } from './config';
import { jsonShape, redactText } from '../redact';
import type { FetchFn } from './oauth';

export type HttpMethod = 'GET' | 'POST' | 'PUT';

/**
 * Bu Worker'ın Paraşüt'te çağırabileceği uçların TAMAMI. Listede olmayan her
 * istek ağa çıkmadan reddedilir. Resmileştirme uçları (e_archives, e_invoices,
 * e_smms, ...) bilinçli olarak yok ve eklenmemeli.
 * Satış faturası: yalnızca okuma ve TASLAK oluşturma (POST /sales_invoices,
 * Faz 1b onayı 2026-11-24). Fatura güncelleme/silme/resmileştirme/iptal ve
 * convert_to_invoice gibi uçlar listede yok.
 */
const ALLOWED_ENDPOINTS: ReadonlyArray<{ method: HttpMethod; path: RegExp }> = [
	{ method: 'GET', path: /^\/contacts$/ },
	{ method: 'POST', path: /^\/contacts$/ },
	{ method: 'GET', path: /^\/contacts\/\d+$/ },
	{ method: 'PUT', path: /^\/contacts\/\d+$/ },
	{ method: 'GET', path: /^\/sales_invoices$/ },
	{ method: 'POST', path: /^\/sales_invoices$/ },
	// Panel → "Faturalı işaretle": girilen fatura ID'sini doğrulamak için (yalnızca okuma).
	{ method: 'GET', path: /^\/sales_invoices\/\d+$/ },
	// Fatura satırlarında ürün/hizmet zorunlu (Paraşüt 422 "Ürün/hizmet doldurulmalı", 2026-11-24).
	{ method: 'GET', path: /^\/products$/ },
	{ method: 'POST', path: /^\/products$/ },
];

export class ForbiddenEndpointError extends Error {
	constructor(method: string, path: string) {
		super(`Paraşüt ucu izin listesinde değil: ${method} ${path}`);
		this.name = 'ForbiddenEndpointError';
	}
}

export class RequestBudgetExceededError extends Error {
	constructor() {
		super('Paraşüt isteği zaman bütçesini aştı');
		this.name = 'RequestBudgetExceededError';
	}
}

/** Loglanabilir hata özeti. `detail` ve `meta` alanları girilen değeri yansıtabileceği için alınmaz. */
/**
 * Loglanabilir hata özeti. `detail` ve diğer serbest metinler redactText ile
 * (e-posta, 7+ haneli sayılar maskeli) alınır; `meta`'dan yalnızca sales_invoice_id.
 */
export interface SafeApiError {
	title?: string;
	detail?: string;
	code?: string;
	pointer?: string;
	parameter?: string;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

export class ParasutApiError extends Error {
	constructor(
		readonly status: number,
		readonly errors: SafeApiError[],
		/** external_reference_key tekrarında Paraşüt'ün döndürdüğü mevcut fatura ID'si (meta.sales_invoice_id). */
		readonly existingSalesInvoiceId: string | null = null,
		/** Yanıt gövdesinin yapısı (alan yolları/tipleri, değer yok) — beklenmeyen biçimleri teşhis için. */
		readonly bodyShape: string[] | 'not-json' | 'empty' = 'empty',
	) {
		const parts = errors
			.map((e) => [e.title ?? e.detail, e.title && e.detail && e.detail !== e.title ? e.detail : undefined, e.pointer ?? e.parameter].filter(Boolean).join(' · '))
			.filter(Boolean);
		super(`Paraşüt API HTTP ${status}${parts.length ? `: ${parts.join('; ')}` : ''}`);
		this.name = 'ParasutApiError';
	}

	static async from(res: Response): Promise<ParasutApiError> {
		const text = await res.text().catch(() => '');
		if (!text.trim()) return new ParasutApiError(res.status, [], null, 'empty');
		let json: unknown;
		try {
			json = JSON.parse(text);
		} catch {
			return new ParasutApiError(res.status, [{ detail: redactText(text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(), 200) }], null, 'not-json');
		}

		const body = (json ?? {}) as Record<string, unknown>;
		let existingSalesInvoiceId: string | null = null;
		const errors: SafeApiError[] = [];

		if (Array.isArray(body.errors)) {
			// JSON:API (dokümandaki biçim)
			for (const e of body.errors as Array<Record<string, unknown>>) {
				const source = (e?.source ?? {}) as Record<string, unknown>;
				const metaId = (e?.meta as Record<string, unknown> | undefined)?.sales_invoice_id;
				if ((typeof metaId === 'string' || typeof metaId === 'number') && String(metaId) !== '') existingSalesInvoiceId = String(metaId);
				const detail = str(e?.detail);
				errors.push({
					title: str(e?.title) ? redactText(str(e.title)!) : undefined,
					detail: detail ? redactText(detail) : undefined,
					code: str(e?.code),
					pointer: str(source.pointer),
					parameter: str(source.parameter),
				});
			}
		} else if (body.errors && typeof body.errors === 'object') {
			// { alan: ["mesaj", ...] } biçimi
			for (const [field, msgs] of Object.entries(body.errors as Record<string, unknown>)) {
				const list = Array.isArray(msgs) ? msgs : [msgs];
				errors.push({ pointer: field, detail: redactText(list.map((m) => (typeof m === 'string' ? m : JSON.stringify(m))).join(', ')) });
			}
		} else {
			const msg = str(body.errors) ?? str(body.error_description) ?? str(body.error) ?? str(body.message);
			if (msg) errors.push({ detail: redactText(msg) });
		}

		return new ParasutApiError(res.status, errors, existingSalesInvoiceId, jsonShape(json));
	}
}

export interface AccessTokenProvider {
	getAccessToken(): Promise<string>;
	refreshAfterUnauthorized(rejectedAccessToken: string): Promise<string>;
}

type Sleep = (ms: number) => Promise<void>;
const defaultSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Isolate içi kayan pencere sınırlayıcı. Farklı isolate'ler arasında
 * paylaşılmaz; aşılırsa Paraşüt'ün 429'u retry ile karşılanır.
 */
export class SlidingWindowRateLimiter {
	private readonly sent: number[] = [];

	constructor(
		private readonly limit: number,
		private readonly windowMs: number,
		private readonly now: () => number = Date.now,
		private readonly sleep: Sleep = defaultSleep,
	) {}

	async acquire(deadline: number): Promise<void> {
		for (;;) {
			const now = this.now();
			while (this.sent.length && this.sent[0] <= now - this.windowMs) this.sent.shift();
			if (this.sent.length < this.limit) {
				this.sent.push(now);
				return;
			}
			const wait = this.sent[0] + this.windowMs - now;
			if (now + wait > deadline) throw new RequestBudgetExceededError();
			await this.sleep(wait);
		}
	}
}

const isolateRateLimiter = new SlidingWindowRateLimiter(RATE_LIMIT.requests, RATE_LIMIT.windowMs);

export interface ParasutClientOptions {
	companyId: string;
	tokens: AccessTokenProvider;
	fetch?: FetchFn;
	rateLimiter?: SlidingWindowRateLimiter;
	sleep?: Sleep;
	now?: () => number;
	maxRetries?: number;
	budgetMs?: number;
}

export interface RequestOptions {
	query?: Record<string, string>;
	body?: unknown;
}

/** Retry-After: saniye ya da HTTP tarihi. Yoksa undefined. */
export function parseRetryAfterMs(header: string | null, now: number): number | undefined {
	if (!header) return undefined;
	const seconds = Number(header);
	if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
	const date = Date.parse(header);
	return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

/**
 * Paraşüt API v4 istemcisi.
 *
 * Retry politikası:
 * - 429: Retry-After (yoksa bir rate-limit penceresi) kadar bekle, tekrar dene.
 * - 401: token'ı bir kez yenile, tekrar dene.
 * - 5xx / ağ hatası: yalnızca GET tekrar denenir. POST'ta istek Paraşüt'e
 *   ulaşmış olabilir; tekrar denemek mükerrer kayıt yaratabilir.
 * - Tüm denemeler budgetMs içinde kalır (waitUntil 30 sn sınırı).
 *
 * URL (sorgu parametrelerinde e-posta olabilir) ve istek/yanıt gövdeleri
 * hiçbir hata mesajına ya da loga yazılmaz.
 */
export class ParasutClient {
	private readonly fetchFn: FetchFn;
	private readonly rateLimiter: SlidingWindowRateLimiter;
	private readonly sleep: Sleep;
	private readonly now: () => number;
	private readonly maxRetries: number;
	private readonly budgetMs: number;

	constructor(private readonly opts: ParasutClientOptions) {
		this.fetchFn = opts.fetch ?? ((input, init) => fetch(input, init));
		this.rateLimiter = opts.rateLimiter ?? isolateRateLimiter;
		this.sleep = opts.sleep ?? defaultSleep;
		this.now = opts.now ?? Date.now;
		this.maxRetries = opts.maxRetries ?? 3;
		this.budgetMs = opts.budgetMs ?? REQUEST_BUDGET_MS;
	}

	async request<T>(method: HttpMethod, path: string, { query, body }: RequestOptions = {}): Promise<T> {
		if (!ALLOWED_ENDPOINTS.some((e) => e.method === method && e.path.test(path))) {
			throw new ForbiddenEndpointError(method, path);
		}

		const url = new URL(`${PARASUT_API_BASE}/${encodeURIComponent(this.opts.companyId)}${path}`);
		if (query) url.search = new URLSearchParams(query).toString();
		const deadline = this.now() + this.budgetMs;

		let token = await this.opts.tokens.getAccessToken();
		let refreshedAfter401 = false;

		for (let attempt = 0; ; attempt++) {
			await this.rateLimiter.acquire(deadline);

			let res: Response;
			try {
				res = await this.fetchFn(url.toString(), {
					method,
					headers: {
						Authorization: `Bearer ${token}`,
						Accept: 'application/json',
						...(body !== undefined ? { 'Content-Type': 'application/vnd.api+json' } : {}),
					},
					body: body !== undefined ? JSON.stringify(body) : undefined,
				});
			} catch (err) {
				if (method === 'GET' && attempt < this.maxRetries) {
					await this.wait(this.backoffMs(attempt), deadline);
					continue;
				}
				throw err;
			}

			if (res.ok) {
				return (res.status === 204 ? undefined : await res.json()) as T;
			}

			if (res.status === 401 && !refreshedAfter401) {
				await res.body?.cancel();
				refreshedAfter401 = true;
				token = await this.opts.tokens.refreshAfterUnauthorized(token);
				continue;
			}

			if (res.status === 429 && attempt < this.maxRetries) {
				await res.body?.cancel();
				const wait = parseRetryAfterMs(res.headers.get('Retry-After'), this.now()) ?? RATE_LIMIT.windowMs;
				await this.wait(wait, deadline);
				continue;
			}

			if (res.status >= 500 && method === 'GET' && attempt < this.maxRetries) {
				await res.body?.cancel();
				await this.wait(this.backoffMs(attempt), deadline);
				continue;
			}

			throw await ParasutApiError.from(res);
		}
	}

	private backoffMs(attempt: number): number {
		return 500 * 2 ** attempt + Math.floor(Math.random() * 250);
	}

	private async wait(ms: number, deadline: number): Promise<void> {
		if (this.now() + ms > deadline) throw new RequestBudgetExceededError();
		await this.sleep(ms);
	}
}
