import { describe, expect, it } from 'vitest';
import { createSessionToken, readSessionCookie, safeNext, SESSION_COOKIE, SESSION_TTL_MS, verifySessionToken } from '../../src/admin/session';

const PW = 'test-admin-password';
const NOW = 1_800_000_000_000;
const ORIGIN = 'https://x.workers.dev';

describe('oturum çerezi', () => {
	it('kendi ürettiği çerezi süresi içinde kabul eder', async () => {
		const token = await createSessionToken(PW, NOW);
		expect(await verifySessionToken(token, PW, NOW + SESSION_TTL_MS - 1)).toBe(true);
	});
	it('süresi dolunca reddeder', async () => {
		const token = await createSessionToken(PW, NOW);
		expect(await verifySessionToken(token, PW, NOW + SESSION_TTL_MS)).toBe(false);
	});
	it('şifre değişince eski çerezler geçersiz', async () => {
		expect(await verifySessionToken(await createSessionToken(PW, NOW), 'yeni-sifre', NOW)).toBe(false);
	});
	it('secret tanımlı değilse reddeder', async () => {
		expect(await verifySessionToken(await createSessionToken(PW, NOW), undefined, NOW)).toBe(false);
	});
	it('bitiş zamanı değiştirilmiş çerezi reddeder', async () => {
		const [v, exp, sig] = (await createSessionToken(PW, NOW)).split('.');
		expect(await verifySessionToken(`${v}.${Number(exp) + 1000}.${sig}`, PW, NOW)).toBe(false);
	});
	it.each(['', 'v1', 'v1.abc.def', 'v2.1800604800000.AAAA', 'v1.1800604800000.!!!!'])('bozuk değer reddedilir: %s', async (t) => {
		expect(await verifySessionToken(t, PW, NOW)).toBe(false);
	});
	it('Cookie başlığından yalnızca kendi çerezini okur', () => {
		const req = new Request(ORIGIN, { headers: { Cookie: `diger=1; ${SESSION_COOKIE}=v1.2.abc; son=2` } });
		expect(readSessionCookie(req)).toBe('v1.2.abc');
		expect(readSessionCookie(new Request(ORIGIN, { headers: { Cookie: 'x__Host-sf_session=1' } }))).toBeNull();
	});
});

describe('safeNext', () => {
	it.each([
		['/admin/invoices?durum=faturasiz', '/admin/invoices?durum=faturasiz'],
		['/parasut/oauth/start', '/parasut/oauth/start'],
		['/admin', '/admin'],
		[null, '/admin'],
		['https://kotu.example/admin', '/admin'],
		['//kotu.example', '/admin'],
		['/\\kotu.example', '/admin'],
		['/shopier/webhook', '/admin'],
		['/admin/login', '/admin'],
		['/admin/../shopier/webhook', '/admin'],
	])('%s → %s', (raw, want) => {
		expect(safeNext(raw, ORIGIN)).toBe(want);
	});
});
