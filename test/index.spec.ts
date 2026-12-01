import { exports } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';

const BASE = 'https://shopier-fatura.example.workers.dev';
const basic = (user: string, pass: string) => ({ Authorization: `Basic ${btoa(`${user}:${pass}`)}` });
const ADMIN = basic('admin', 'test-admin-password');

describe('Paraşüt yönetim uçları', () => {
	it.each([
		['şifresiz', {}],
		['yanlış şifre', basic('admin', 'yanlis')],
		['yanlış kullanıcı', basic('root', 'test-admin-password')],
	])('/parasut/oauth/start %s → 401', async (_name, headers) => {
		const res = await exports.default.fetch(`${BASE}/parasut/oauth/start`, { headers, redirect: 'manual' });
		expect(res.status).toBe(401);
		expect(res.headers.get('WWW-Authenticate')).toContain('Basic');
	});

	it('/parasut/oauth/start doğru şifreyle Paraşüt’e yönlendirir', async () => {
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

	it('/parasut/status şifresiz 401, şifreyle token değeri olmadan durum döner', async () => {
		expect((await exports.default.fetch(`${BASE}/parasut/status`)).status).toBe(401);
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

describe('/admin', () => {
	it('şifresiz 401', async () => {
		expect((await exports.default.fetch(`${BASE}/admin`)).status).toBe(401);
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
	it('şifresiz 401', async () => {
		expect((await exports.default.fetch(`${BASE}/admin/invoices`)).status).toBe(401);
	});
	it('Paraşüt bağlı değilken 409', async () => {
		expect((await exports.default.fetch(`${BASE}/admin/invoices`, { headers: ADMIN })).status).toBe(409);
	});
	it('geçersiz since 400', async () => {
		expect((await exports.default.fetch(`${BASE}/admin/invoices?since=dun`, { headers: ADMIN })).status).toBe(400);
	});
});

describe('/admin/invoices/create', () => {
	it('şifresiz 401', async () => {
		expect((await exports.default.fetch(`${BASE}/admin/invoices/create`)).status).toBe(401);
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
	it('şifresiz 401', async () => {
		expect((await exports.default.fetch(`${BASE}/admin/backfill?since=2026-11-18`)).status).toBe(401);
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
	it('şifresiz 401', async () => {
		expect((await post({ Origin: BASE }, 'order=1&invoice=2')).status).toBe(401);
	});
	it('başka kökenden 403', async () => {
		expect((await post({ ...ADMIN, Origin: 'https://kotu.example' }, 'order=1&invoice=2')).status).toBe(403);
	});
	it.each([
		['geçersiz sipariş', 'order=..%2Fx&invoice=2'],
		['geçersiz fatura ID', 'order=1&invoice=2%2Fe_archives'],
		['fatura ID yok', 'order=1'],
	])('%s → 400', async (_n, body) => {
		expect((await post({ ...ADMIN, Origin: BASE }, body)).status).toBe(400);
	});
	it('Paraşüt bağlı değilken 409', async () => {
		expect((await post({ ...ADMIN, Origin: BASE }, 'order=1&invoice=2')).status).toBe(409);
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
	it('şifresiz 401', async () => {
		expect((await exports.default.fetch(`${BASE}/admin/contacts/review`)).status).toBe(401);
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
	it('şifresiz 401', async () => {
		expect((await exports.default.fetch(`${BASE}/admin/contacts/defaults`)).status).toBe(401);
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
