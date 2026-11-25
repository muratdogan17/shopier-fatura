import { describe, expect, it, vi } from 'vitest';
import {
	ForbiddenEndpointError,
	ParasutApiError,
	ParasutClient,
	RequestBudgetExceededError,
	SlidingWindowRateLimiter,
	parseRetryAfterMs,
	type AccessTokenProvider,
	type HttpMethod,
} from '../../src/parasut/client';
import { fakeClock, fakeFetch, json } from '../helpers';

function setup(...responders: Parameters<typeof fakeFetch>) {
	const clock = fakeClock();
	const http = fakeFetch(...responders);
	const tokens: AccessTokenProvider = {
		getAccessToken: vi.fn(async () => 'token-1'),
		refreshAfterUnauthorized: vi.fn(async () => 'token-2'),
	};
	const client = new ParasutClient({
		companyId: '115',
		tokens,
		fetch: http.fn,
		sleep: clock.sleep,
		now: clock.now,
		rateLimiter: new SlidingWindowRateLimiter(10, 10_000, clock.now, clock.sleep),
	});
	return { client, http, clock, tokens };
}

describe('ParasutClient izin listesi', () => {
	it.each<[HttpMethod, string]>([
		['POST', '/e_archives'],
		['POST', '/e_invoices'],
		['POST', '/e_smms'],
		['GET', '/e_archives/1/pdf'],
		['POST', '/sales_invoices/1/payments'],
		['PUT', '/products/1'],
		['GET', '/products/1'],
		['PUT', '/sales_invoices/1'],
		['GET', '/sales_invoices/1/pdf'],
		['PATCH' as HttpMethod, '/sales_invoices/1/convert_to_invoice'],
		['POST', '/contacts/1'],
		['PUT', '/contacts'],
		['PUT', '/contacts/1/../../e_archives'],
		['GET', '/contacts/abc'],
		['POST', '/contacts/../e_archives'],
	])('%s %s ağa çıkmadan reddedilir', async (method, path) => {
		const { client, http, tokens } = setup();
		await expect(client.request(method, path)).rejects.toBeInstanceOf(ForbiddenEndpointError);
		expect(http.calls).toHaveLength(0);
		expect(tokens.getAccessToken).not.toHaveBeenCalled();
	});

	it('GET /contacts: firma ID, filtre ve header doğru', async () => {
		const { client, http } = setup(json({ data: [] }));
		await client.request('GET', '/contacts', { query: { 'filter[email]': 'a@b.com' } });

		const url = new URL(http.calls[0].url);
		expect(url.origin + url.pathname).toBe('https://api.parasut.com/v4/115/contacts');
		expect(url.searchParams.get('filter[email]')).toBe('a@b.com');
		expect(http.calls[0].headers.get('Authorization')).toBe('Bearer token-1');
		expect(http.calls[0].headers.get('Content-Type')).toBeNull();
	});

	it('POST /contacts: JSON:API gövdesi ve Content-Type', async () => {
		const { client, http } = setup(json({ data: { id: '9' } }, 201));
		const body = { data: { type: 'contacts', attributes: { name: 'X', account_type: 'customer' } } };
		await client.request('POST', '/contacts', { body });
		expect(http.calls[0].headers.get('Content-Type')).toBe('application/vnd.api+json');
		expect(JSON.parse(http.calls[0].body!)).toEqual(body);
	});
});

describe('ParasutClient retry', () => {
	it('429 + Retry-After: belirtilen süre beklenip tekrar denenir', async () => {
		const { client, http, clock } = setup(json({}, 429, { 'Retry-After': '3' }), json({ data: [] }));
		await expect(client.request('GET', '/contacts')).resolves.toEqual({ data: [] });
		expect(http.calls).toHaveLength(2);
		expect(clock.sleeps).toEqual([3000]);
	});

	it('429, Retry-After yok: bir rate-limit penceresi beklenir', async () => {
		const { client, clock } = setup(json({}, 429), json({ data: [] }));
		await client.request('GET', '/contacts');
		expect(clock.sleeps).toEqual([10_000]);
	});

	it('POST de 429 sonrası tekrar denenir (istek işlenmeden reddedildi)', async () => {
		const { client, http } = setup(json({}, 429, { 'Retry-After': '1' }), json({ data: { id: '9' } }, 201));
		await client.request('POST', '/contacts', { body: {} });
		expect(http.calls).toHaveLength(2);
	});

	it('401: token bir kez yenilenir ve yeni token ile tekrar denenir', async () => {
		const { client, http, tokens } = setup(json({}, 401), json({ data: [] }));
		await client.request('GET', '/contacts');
		expect(tokens.refreshAfterUnauthorized).toHaveBeenCalledWith('token-1');
		expect(http.calls[1].headers.get('Authorization')).toBe('Bearer token-2');
	});

	it('art arda iki 401: ikinci kez yenilemez, hata fırlatır', async () => {
		const { client, tokens } = setup(json({}, 401), json({}, 401));
		await expect(client.request('GET', '/contacts')).rejects.toMatchObject({ status: 401 });
		expect(tokens.refreshAfterUnauthorized).toHaveBeenCalledTimes(1);
	});

	it('GET 503: tekrar denenir', async () => {
		const { client, http } = setup(json({}, 503), json({ data: [] }));
		await client.request('GET', '/contacts');
		expect(http.calls).toHaveLength(2);
	});

	it('PUT 503: tekrar denenmez', async () => {
		const { client, http } = setup(json({}, 503));
		await expect(client.request('PUT', '/contacts/5', { body: {} })).rejects.toBeInstanceOf(ParasutApiError);
		expect(http.calls).toHaveLength(1);
	});

	it('POST 503: mükerrer kayıt riski yüzünden tekrar denenmez', async () => {
		const { client, http } = setup(json({}, 503));
		await expect(client.request('POST', '/contacts', { body: {} })).rejects.toBeInstanceOf(ParasutApiError);
		expect(http.calls).toHaveLength(1);
	});

	it('POST ağ hatası: tekrar denenmez', async () => {
		const { client, http } = setup(() => {
			throw new TypeError('network');
		});
		await expect(client.request('POST', '/contacts', { body: {} })).rejects.toThrow('network');
		expect(http.calls).toHaveLength(1);
	});

	it('403: tekrar denenmez', async () => {
		const { client, http } = setup(json({ errors: [{ title: 'Forbidden' }] }, 403));
		await expect(client.request('GET', '/contacts')).rejects.toMatchObject({ status: 403 });
		expect(http.calls).toHaveLength(1);
	});

	it('zaman bütçesini aşacak bekleme yapılmaz', async () => {
		const { client, http } = setup(json({}, 429, { 'Retry-After': '25' }));
		await expect(client.request('GET', '/contacts')).rejects.toBeInstanceOf(RequestBudgetExceededError);
		expect(http.calls).toHaveLength(1);
	});
});

describe('ParasutApiError', () => {
	it('external_reference_key tekrarında meta.sales_invoice_id alınır, meta’nın geri kalanı alınmaz', async () => {
		const res = new Response(
			JSON.stringify({ errors: [{ title: 'Bu key ile daha önce bir fatura oluşturulmuş.', meta: { sales_invoice_id: 9001, other: 'gizli' } }] }),
			{ status: 422 },
		);
		const err = await ParasutApiError.from(res);
		expect(err.existingSalesInvoiceId).toBe('9001');
		expect(JSON.stringify(err)).not.toContain('gizli');
	});

	it('detail maskelenerek alınır; meta alınmaz', async () => {
		const res = new Response(
			JSON.stringify({
				errors: [
					{
						title: 'Geçersiz',
						detail: 'ali@example.com zaten kayıtlı, tel +90 555 123 45 67, TCKN 12345678950, satır 2 tutar 250.00',
						source: { pointer: '/data/attributes/email' },
						meta: { x: 'gizli' },
					},
				],
			}),
			{ status: 422 },
		);
		const err = await ParasutApiError.from(res);
		expect(err.errors).toEqual([
			{
				title: 'Geçersiz',
				detail: '[e-posta] zaten kayıtlı, tel [numara], TCKN [numara], satır 2 tutar 250.00',
				code: undefined,
				pointer: '/data/attributes/email',
				parameter: undefined,
			},
		]);
		for (const pii of ['ali@example.com', '555', '12345678950', 'gizli']) expect(JSON.stringify(err) + err.message).not.toContain(pii);
	});

	it('başlıksız JSON:API hatası: detail mesajda görünür', async () => {
		const res = new Response(JSON.stringify({ errors: [{ detail: 'Ürün seçilmelidir', source: { pointer: '/data/relationships/details/data/0' } }] }), { status: 422 });
		const err = await ParasutApiError.from(res);
		expect(err.message).toBe('Paraşüt API HTTP 422: Ürün seçilmelidir · /data/relationships/details/data/0');
	});

	it('{ alan: [mesajlar] } biçimi', async () => {
		const res = new Response(JSON.stringify({ errors: { details: ['boş olamaz'], contact: ['bulunamadı'] } }), { status: 422 });
		const err = await ParasutApiError.from(res);
		expect(err.message).toBe('Paraşüt API HTTP 422: boş olamaz · details; bulunamadı · contact');
		expect(err.bodyShape).toEqual(['$: object', 'errors.contact: array', 'errors.contact[]: string', 'errors.details: array', 'errors.details[]: string', 'errors: object']);
	});

	it('düz error/message alanı', async () => {
		const err = await ParasutApiError.from(new Response(JSON.stringify({ error: 'invalid_request', message: 'x' }), { status: 422 }));
		expect(err.message).toBe('Paraşüt API HTTP 422: invalid_request');
	});

	it('JSON olmayan gövde: HTML etiketleri atılır, metin maskelenir', async () => {
		const err = await ParasutApiError.from(new Response('<html><body><h1>Unprocessable</h1> a@b.co</body></html>', { status: 422 }));
		expect(err.bodyShape).toBe('not-json');
		expect(err.message).toBe('Paraşüt API HTTP 422: Unprocessable [e-posta]');
	});

	it('boş gövde', async () => {
		const err = await ParasutApiError.from(new Response('', { status: 422 }));
		expect(err.bodyShape).toBe('empty');
		expect(err.message).toBe('Paraşüt API HTTP 422');
	});
});

describe('SlidingWindowRateLimiter', () => {
	it('pencere dolunca en eski istek pencereden çıkana kadar bekler', async () => {
		const clock = fakeClock();
		const limiter = new SlidingWindowRateLimiter(10, 10_000, clock.now, clock.sleep);
		for (let i = 0; i < 10; i++) await limiter.acquire(Infinity);
		expect(clock.sleeps).toEqual([]);
		clock.advance(4_000);
		await limiter.acquire(Infinity);
		expect(clock.sleeps).toEqual([6_000]);
	});
});

describe('parseRetryAfterMs', () => {
	it('saniye, HTTP tarihi ve geçersiz değer', () => {
		const now = Date.parse('2026-11-24T10:00:00Z');
		expect(parseRetryAfterMs('5', now)).toBe(5000);
		expect(parseRetryAfterMs('Tue, 24 Nov 2026 10:00:07 GMT', now)).toBe(7000);
		expect(parseRetryAfterMs('abc', now)).toBeUndefined();
		expect(parseRetryAfterMs(null, now)).toBeUndefined();
	});
});
