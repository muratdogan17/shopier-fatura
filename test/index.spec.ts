import { exports } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { createSessionToken, SESSION_COOKIE, SESSION_TTL_MS } from '../src/admin/session';

const BASE = 'https://shopier-fatura.example.workers.dev';
const PASSWORD = 'test-admin-password';
const cookie = (token: string) => ({ Cookie: `${SESSION_COOKIE}=${token}` });
const ADMIN = cookie(await createSessionToken(PASSWORD, Date.now()));

/** Oturumsuz GET giriş sayfasına, dönüş adresiyle yönlenir. */
async function expectLoginRedirect(path: string, headers: Record<string, string> = {}) {
	const res = await exports.default.fetch(`${BASE}${path}`, { headers, redirect: 'manual' });
	expect(res.status).toBe(302);
	expect(res.headers.get('Location')).toBe(`/admin/login?next=${encodeURIComponent(path)}`);
	expect(res.headers.get('WWW-Authenticate')).toBeNull();
}

describe('Paraşüt yönetim uçları', () => {
	it.each([
		['oturumsuz', {}],
		['imzası bozuk çerez', cookie('v1.9999999999999.' + 'A'.repeat(43))],
		['başka şifreyle imzalanmış çerez', null],
		['süresi dolmuş çerez', 'expired'],
	])('/parasut/oauth/start %s → giriş sayfası', async (_name, h) => {
		const headers =
			h === null
				? cookie(await createSessionToken('baska-sifre', Date.now()))
				: h === 'expired'
					? cookie(await createSessionToken(PASSWORD, Date.now() - SESSION_TTL_MS - 1000))
					: (h as Record<string, string>);
		await expectLoginRedirect('/parasut/oauth/start', headers);
	});

	it('/parasut/oauth/start oturumla Paraşüt’e yönlendirir', async () => {
		const res = await exports.default.fetch(`${BASE}/parasut/oauth/start`, { headers: ADMIN, redirect: 'manual' });
		expect(res.status).toBe(302);
		const location = new URL(res.headers.get('Location')!);
		expect(location.host).toBe('id.parasut.com');
		expect(location.searchParams.get('client_id')).toBe('test-client-id');
		expect(location.searchParams.get('code_challenge_method')).toBe('S256');
		// Redirect URI koda gömülü değil; isteğin geldiği kökenden türetilir.
		expect(location.searchParams.get('redirect_uri')).toBe(`${BASE}/parasut/oauth/callback`);
		expect(res.headers.get('Cache-Control')).toBe('no-store');
	});

	it('/parasut/status oturumsuz giriş sayfasına, oturumla token değeri olmadan durum döner', async () => {
		await expectLoginRedirect('/parasut/status');
		const res = await exports.default.fetch(`${BASE}/parasut/status`, { headers: ADMIN });
		expect(await res.json()).toMatchObject({ linked: false, reauthRequired: false });
	});

	it('callback: bilinmeyen state 400, Paraşüt’e istek atılmaz', async () => {
		const res = await exports.default.fetch(`${BASE}/parasut/oauth/callback?code=abc&state=uydurma`);
		expect(res.status).toBe(400);
		expect(await res.text()).not.toContain('abc');
	});

	it('callback: Paraşüt hata döndürdüyse 400', async () => {
		const res = await exports.default.fetch(`${BASE}/parasut/oauth/callback?error=access_denied`);
		expect(res.status).toBe(400);
	});
});

describe('/admin/login', () => {
	const post = (headers: Record<string, string>, body: string) =>
		exports.default.fetch(`${BASE}/admin/login`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
			body,
			redirect: 'manual',
		});

	it('giriş formunu dönüş adresiyle gösterir', async () => {
		const res = await exports.default.fetch(`${BASE}/admin/login?next=%2Fadmin%2Finvoices`);
		expect(res.status).toBe(200);
		const body = await res.text();
		expect(body).toContain('type="password"');
		expect(body).toContain('name="next" value="/admin/invoices"');
		expect(body).toContain('autocomplete="current-password"');
	});

	it('oturum varken giriş sayfası doğrudan hedefe gider', async () => {
		const res = await exports.default.fetch(`${BASE}/admin/login?next=%2Fadmin%2Fbackfill`, { headers: ADMIN, redirect: 'manual' });
		expect(res.status).toBe(303);
		expect(res.headers.get('Location')).toBe('/admin/backfill');
	});

	it('yanlış şifre 401, çerez verilmez', async () => {
		const res = await post({ Origin: BASE }, 'password=yanlis&next=%2Fadmin');
		expect(res.status).toBe(401);
		expect(res.headers.get('Set-Cookie')).toBeNull();
		expect(await res.text()).toContain('Şifre hatalı');
	});

	it('doğru şifre: güvenli çerez + hedefe 303; çerezle panel açılır', async () => {
		const res = await post({ Origin: BASE }, `password=${PASSWORD}&next=%2Fadmin%2Fcontacts%2Freview`);
		expect(res.status).toBe(303);
		expect(res.headers.get('Location')).toBe('/admin/contacts/review');
		const setCookie = res.headers.get('Set-Cookie')!;
		expect(setCookie).toMatch(new RegExp(`^${SESSION_COOKIE}=v1\\.`));
		for (const attr of ['Path=/', 'Secure', 'HttpOnly', 'SameSite=Strict', 'Max-Age=604800']) expect(setCookie).toContain(attr);
		const token = setCookie.split(';')[0].split('=').slice(1).join('=');
		const page = await exports.default.fetch(`${BASE}/admin`, { headers: cookie(token) });
		expect(page.status).toBe(200);
		expect(await page.text()).toContain('action="/admin/logout"');
	});

	it.each([
		['dış site', 'https://kotu.example/admin'],
		['protokolsüz dış site', '//kotu.example/admin'],
		['ters bölü', '/\\kotu.example'],
		['panel dışı yol', '/shopier/webhook'],
	])('dönüş adresi %s ise /admin’e gider', async (_n, next) => {
		const res = await post({ Origin: BASE }, `password=${PASSWORD}&next=${encodeURIComponent(next)}`);
		expect(res.status).toBe(303);
		expect(res.headers.get('Location')).toBe('/admin');
	});

	it('başka kökenden giriş 403 (login CSRF)', async () => {
		const res = await post({ Origin: 'https://kotu.example' }, `password=${PASSWORD}`);
		expect(res.status).toBe(403);
		expect(res.headers.get('Set-Cookie')).toBeNull();
	});

	it('şifre loglanmaz', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const log = vi.spyOn(console, 'log').mockImplementation(() => {});
		await post({ Origin: BASE }, 'password=gizli-deneme-123');
		await post({ Origin: BASE }, `password=${PASSWORD}`);
		const logged = JSON.stringify([...warn.mock.calls, ...log.mock.calls]);
		warn.mockRestore();
		log.mockRestore();
		expect(logged).not.toContain('gizli-deneme-123');
		expect(logged).not.toContain(PASSWORD);
	});
});

describe('/admin/logout', () => {
	it('çerezi siler ve giriş sayfasına döner', async () => {
		const res = await exports.default.fetch(`${BASE}/admin/logout`, { method: 'POST', headers: { ...ADMIN, Origin: BASE }, redirect: 'manual' });
		expect(res.status).toBe(303);
		expect(res.headers.get('Location')).toBe('/admin/login?cikis=1');
		expect(res.headers.get('Set-Cookie')).toContain('Max-Age=0');
	});
	it('başka kökenden 403', async () => {
		const res = await exports.default.fetch(`${BASE}/admin/logout`, { method: 'POST', headers: { ...ADMIN, Origin: 'https://kotu.example' }, redirect: 'manual' });
		expect(res.status).toBe(403);
	});
});

describe('/admin', () => {
	it('oturumsuz → giriş sayfası', async () => {
		await expectLoginRedirect('/admin');
	});
	it('genel durum: bağlı değil, işlenmiş sipariş 0', async () => {
		const res = await exports.default.fetch(`${BASE}/admin/`, { headers: ADMIN });
		expect(res.status).toBe(200);
		expect(res.headers.get('Content-Type')).toContain('text/html');
		expect(res.headers.get('X-Frame-Options')).toBe('DENY');
		// no-referrer form POST'larında Origin'i "null" yapıyor; same-origin olmalı.
		expect(res.headers.get('Referrer-Policy')).toBe('same-origin');
		const body = await res.text();
		expect(body).toContain('Genel durum');
		expect(body).toContain('Paraşüt henüz bağlanmadı');
	});
});

describe('/admin/invoices', () => {
	it('oturumsuz → giriş sayfası', async () => {
		await expectLoginRedirect('/admin/invoices');
	});
	it('Paraşüt bağlı değilken 409', async () => {
		expect((await exports.default.fetch(`${BASE}/admin/invoices`, { headers: ADMIN })).status).toBe(409);
	});
	it('geçersiz since 400', async () => {
		expect((await exports.default.fetch(`${BASE}/admin/invoices?since=dun`, { headers: ADMIN })).status).toBe(400);
		expect((await exports.default.fetch(`${BASE}/admin/invoices?since=2999-01-01`, { headers: ADMIN })).status).toBe(400);
		expect((await exports.default.fetch(`${BASE}/admin/invoices/create?since=2999-01-01`, { headers: ADMIN })).status).toBe(400);
	});
});

describe('/admin/invoices/create', () => {
	it('oturumsuz → giriş sayfası', async () => {
		await expectLoginRedirect('/admin/invoices/create');
	});
	it('Paraşüt bağlı değilken 409', async () => {
		expect((await exports.default.fetch(`${BASE}/admin/invoices/create`, { headers: ADMIN })).status).toBe(409);
	});
	it('POST başka kökenden 403', async () => {
		const res = await exports.default.fetch(`${BASE}/admin/invoices/create`, {
			method: 'POST',
			headers: { ...ADMIN, Origin: 'https://kotu.example', 'Content-Type': 'application/x-www-form-urlencoded' },
			body: 'only=1',
		});
		expect(res.status).toBe(403);
	});
	it('regresyon: tarayıcı Origin "null" gönderse de aynı siteden gelen POST kabul edilir (bağlı değil → 409)', async () => {
		const res = await exports.default.fetch(`${BASE}/admin/invoices/create`, {
			method: 'POST',
			headers: { ...ADMIN, Origin: 'null', 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/x-www-form-urlencoded' },
			body: '',
		});
		expect(res.status).toBe(409);
	});
	it('POST geçersiz sipariş ID 400', async () => {
		const res = await exports.default.fetch(`${BASE}/admin/invoices/create`, {
			method: 'POST',
			headers: { ...ADMIN, Origin: BASE, 'Content-Type': 'application/x-www-form-urlencoded' },
			body: 'only=..%2Fe_archives',
		});
		expect(res.status).toBe(400);
	});
});

describe('/admin/backfill', () => {
	it('oturumsuz → giriş sayfası', async () => {
		await expectLoginRedirect('/admin/backfill?since=2026-11-18');
	});

	it('since yoksa tarih formu gösterir (Shopier’e istek atmaz)', async () => {
		const res = await exports.default.fetch(`${BASE}/admin/backfill`, { headers: ADMIN });
		expect(res.status).toBe(200);
		const body = await res.text();
		expect(body).toContain('type="date"');
		expect(body).toMatch(/name="since" value="\d{4}-\d{2}-\d{2}"/);
	});

	it('geçersiz tarih 400', async () => {
		const res = await exports.default.fetch(`${BASE}/admin/backfill?since=18-11-2026`, { headers: ADMIN });
		expect(res.status).toBe(400);
	});

	it('Paraşüt bağlı değilken 409 ve Shopier’e istek atılmaz', async () => {
		const res = await exports.default.fetch(`${BASE}/admin/backfill?since=2026-11-18`, { headers: ADMIN });
		expect(res.status).toBe(409);
		expect(await res.text()).toContain('/parasut/oauth/start');
	});

	it('POST başka kökenden gelirse 403 (CSRF)', async () => {
		const res = await exports.default.fetch(`${BASE}/admin/backfill`, {
			method: 'POST',
			headers: { ...ADMIN, Origin: 'https://kotu.example', 'Content-Type': 'application/x-www-form-urlencoded' },
			body: 'since=2026-11-18',
		});
		expect(res.status).toBe(403);
	});

	it('POST Origin header’ı olmadan 403', async () => {
		const res = await exports.default.fetch(`${BASE}/admin/backfill`, {
			method: 'POST',
			headers: { ...ADMIN, 'Content-Type': 'application/x-www-form-urlencoded' },
			body: 'since=2026-11-18',
		});
		expect(res.status).toBe(403);
	});
});

describe('/admin/invoices/mark', () => {
	const post = (headers: Record<string, string>, body: string) =>
		exports.default.fetch(`${BASE}/admin/invoices/mark`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers }, body });
	it('oturumsuz POST 401 (yönlendirme yok)', async () => {
		const res = await post({ Origin: BASE }, 'order=1&invoice=2');
		expect(res.status).toBe(401);
		expect(res.headers.get('Location')).toBeNull();
	});
	it('başka kökenden 403', async () => {
		expect((await post({ ...ADMIN, Origin: 'https://kotu.example' }, 'order=1&invoice=2')).status).toBe(403);
	});
	it.each([
		['geçersiz sipariş', 'order=..%2Fx&invoice=2'],
		['geçersiz fatura ID', 'order=1&invoice=2%2Fe_archives'],
		['fatura ID yok', 'order=1&date=2026-11-18'],
		['sipariş tarihi yok', 'order=1&invoice=2'],
		['geçersiz sipariş tarihi', 'order=1&invoice=2&date=2026-02-30'],
	])('%s → 400', async (_n, body) => {
		expect((await post({ ...ADMIN, Origin: BASE }, body)).status).toBe(400);
	});
	it('Paraşüt bağlı değilken 409', async () => {
		expect((await post({ ...ADMIN, Origin: BASE }, 'order=1&invoice=2&date=2026-11-18')).status).toBe(409);
	});
	it('işaret yoksa kaldırma uyarı verir', async () => {
		const res = await post({ ...ADMIN, Origin: BASE }, 'order=1&unmark=1');
		expect(res.status).toBe(200);
		expect(await res.text()).toContain('İşaret bulunamadı');
	});
});

describe('/admin/contacts/review', () => {
	const post = (headers: Record<string, string>, body: string) =>
		exports.default.fetch(`${BASE}/admin/contacts/review`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers }, body });
	it('oturumsuz → giriş sayfası', async () => {
		await expectLoginRedirect('/admin/contacts/review');
	});
	it('liste boşken sayfa açılır', async () => {
		const res = await exports.default.fetch(`${BASE}/admin/contacts/review`, { headers: ADMIN });
		expect(res.status).toBe(200);
		expect(await res.text()).toContain('Karar bekleyen sipariş yok.');
	});
	it('başka kökenden 403', async () => {
		expect((await post({ ...ADMIN, Origin: 'https://kotu.example' }, 'order=1&decision=create')).status).toBe(403);
	});
	it.each([
		['geçersiz sipariş', 'order=x&decision=create'],
		['geçersiz karar', 'order=1&decision=sil'],
		['bağla ama contact yok', 'order=1&decision=link'],
	])('%s → 400', async (_n, body) => {
		expect((await post({ ...ADMIN, Origin: BASE }, body)).status).toBe(400);
	});
});

describe('/admin/contacts/defaults', () => {
	it('eski /admin/contacts/tax-number adresi yeni sayfaya yönlenir', async () => {
		const res = await exports.default.fetch(`${BASE}/admin/contacts/tax-number`, { redirect: 'manual' });
		expect(res.status).toBe(301);
		expect(res.headers.get('Location')).toBe('/admin/contacts/defaults');
	});
	it('oturumsuz → giriş sayfası', async () => {
		await expectLoginRedirect('/admin/contacts/defaults');
	});
	it('Paraşüt bağlı değilken 409', async () => {
		expect((await exports.default.fetch(`${BASE}/admin/contacts/defaults`, { headers: ADMIN })).status).toBe(409);
	});
	it('POST başka kökenden 403', async () => {
		const res = await exports.default.fetch(`${BASE}/admin/contacts/defaults`, {
			method: 'POST',
			headers: { ...ADMIN, Origin: 'https://kotu.example', 'Content-Type': 'application/x-www-form-urlencoded' },
			body: 'only=1',
		});
		expect(res.status).toBe(403);
	});
	it('POST geçersiz contact ID 400', async () => {
		const res = await exports.default.fetch(`${BASE}/admin/contacts/defaults`, {
			method: 'POST',
			headers: { ...ADMIN, Origin: BASE, 'Content-Type': 'application/x-www-form-urlencoded' },
			body: 'only=1%2F..%2Fe_archives',
		});
		expect(res.status).toBe(400);
	});
});

describe('/shopier/webhook (geçici)', () => {
	it('gövdedeki değerleri loglamaz, yalnızca alan yollarını loglar', async () => {
		const log = vi.spyOn(console, 'log').mockImplementation(() => {});
		const res = await exports.default.fetch(`${BASE}/shopier/webhook`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', 'Shopier-Signature': 'ab'.repeat(32) },
			body: JSON.stringify({ id: '400000001', shippingInfo: { email: 'gizli@example.com', phone: '+90 555 000 00 00' } }),
		});
		expect(res.status).toBe(200);
		const logged = JSON.stringify(log.mock.calls);
		log.mockRestore();
		expect(logged).not.toContain('gizli@example.com');
		expect(logged).not.toContain('555');
		expect(logged).not.toContain('400000001');
		expect(logged).toContain('shippingInfo.email: string');
		expect(logged).toContain('"charset":"hex"');
	});

	it('kullanılmayan /shopier/oauth/callback artık code’u geri yansıtmaz', async () => {
		const res = await exports.default.fetch(`${BASE}/shopier/oauth/callback?code=gizli-kod`);
		expect(res.status).toBe(404);
		expect(await res.text()).not.toContain('gizli-kod');
	});
});
