import { describe, expect, it } from 'vitest';
import { PARASUT_TOKEN_URL } from '../../src/parasut/config';

const PARASUT_REDIRECT_URI = 'https://shopier-fatura.example.workers.dev/parasut/oauth/callback';
import { codeChallengeS256 } from '../../src/parasut/pkce';
import { AuthorizationError, NotLinkedError, TokenManager } from '../../src/parasut/token-manager';
import { fakeClock, fakeFetch, json, MapStorage } from '../helpers';

const creds = { clientId: 'cid', clientSecret: 'csecret' };

const tokenResponse = (n: number, extra: Record<string, unknown> = {}) =>
	json({ access_token: `access-${n}`, expires_in: 300, refresh_token: `refresh-${n}`, refresh_expires_in: 2_592_000, ...extra });

function setup(...responders: Parameters<typeof fakeFetch>) {
	const storage = new MapStorage();
	const clock = fakeClock();
	const http = fakeFetch(...responders);
	const manager = new TokenManager({ storage, fetch: http.fn, credentials: creds, now: clock.now });
	return { storage, clock, http, manager };
}

async function linked(...refreshResponders: Parameters<typeof fakeFetch>) {
	const ctx = setup(tokenResponse(1), ...refreshResponders);
	const url = new URL(await ctx.manager.startAuthorization(PARASUT_REDIRECT_URI));
	await ctx.manager.completeAuthorization(url.searchParams.get('state')!, 'auth-code');
	return ctx;
}

describe('TokenManager yetkilendirme (PKCE)', () => {
	it('yetkilendirme URL’i gerekli parametreleri ve S256 challenge’ı içerir', async () => {
		const { manager, storage } = setup();
		const url = new URL(await manager.startAuthorization(PARASUT_REDIRECT_URI));
		const pending = storage.map.get('pending_auth') as { state: string; codeVerifier: string };

		expect(url.origin + url.pathname).toBe('https://id.parasut.com/realms/parasut/protocol/openid-connect/auth');
		expect(url.searchParams.get('client_id')).toBe('cid');
		expect(url.searchParams.get('redirect_uri')).toBe(PARASUT_REDIRECT_URI);
		expect(url.searchParams.get('response_type')).toBe('code');
		expect(url.searchParams.get('scope')).toBe('openid offline_access');
		expect(url.searchParams.get('code_challenge_method')).toBe('S256');
		expect(url.searchParams.get('state')).toBe(pending.state);
		expect(url.searchParams.get('code_challenge')).toBe(await codeChallengeS256(pending.codeVerifier));
		expect(pending.codeVerifier).toMatch(/^[A-Za-z0-9\-._~]{43,128}$/);
		expect(url.toString()).not.toContain('csecret');
	});

	it('doğru state: code + verifier ile token alınır ve saklanır', async () => {
		const { manager, http, storage } = setup(tokenResponse(1));
		const url = new URL(await manager.startAuthorization(PARASUT_REDIRECT_URI));
		const verifier = (storage.map.get('pending_auth') as { codeVerifier: string }).codeVerifier;

		await manager.completeAuthorization(url.searchParams.get('state')!, 'auth-code');

		expect(http.calls[0].url).toBe(PARASUT_TOKEN_URL);
		expect(http.calls[0].headers.get('Content-Type')).toBe('application/x-www-form-urlencoded');
		const form = new URLSearchParams(http.calls[0].body);
		expect(Object.fromEntries(form)).toEqual({
			grant_type: 'authorization_code',
			code: 'auth-code',
			redirect_uri: PARASUT_REDIRECT_URI,
			code_verifier: verifier,
			client_id: 'cid',
			client_secret: 'csecret',
		});
		expect(await manager.getAccessToken()).toBe('access-1');
		expect(await manager.status()).toMatchObject({ linked: true, reauthRequired: false });
	});

	it('yanlış state reddedilir, token isteği atılmaz', async () => {
		const { manager, http } = setup();
		await manager.startAuthorization(PARASUT_REDIRECT_URI);
		await expect(manager.completeAuthorization('baska-state', 'auth-code')).rejects.toBeInstanceOf(AuthorizationError);
		expect(http.calls).toHaveLength(0);
	});

	it('state tek kullanımlıktır', async () => {
		const { manager } = setup(tokenResponse(1));
		const state = new URL(await manager.startAuthorization(PARASUT_REDIRECT_URI)).searchParams.get('state')!;
		await manager.completeAuthorization(state, 'auth-code');
		await expect(manager.completeAuthorization(state, 'auth-code')).rejects.toBeInstanceOf(AuthorizationError);
	});

	it('süresi dolmuş yetkilendirme reddedilir', async () => {
		const { manager, clock, http } = setup();
		const state = new URL(await manager.startAuthorization(PARASUT_REDIRECT_URI)).searchParams.get('state')!;
		clock.advance(11 * 60_000);
		await expect(manager.completeAuthorization(state, 'auth-code')).rejects.toThrow('süresi doldu');
		expect(http.calls).toHaveLength(0);
	});

	it('refresh_token gelmezse (offline_access yok) bağlantı kurulmaz', async () => {
		const { manager, storage } = setup(json({ access_token: 'a', expires_in: 300 }));
		const state = new URL(await manager.startAuthorization(PARASUT_REDIRECT_URI)).searchParams.get('state')!;
		await expect(manager.completeAuthorization(state, 'auth-code')).rejects.toBeInstanceOf(AuthorizationError);
		expect(storage.map.has('tokens')).toBe(false);
	});
});

describe('TokenManager yenileme', () => {
	it('bağlı değilken NotLinkedError', async () => {
		const { manager } = setup();
		await expect(manager.getAccessToken()).rejects.toBeInstanceOf(NotLinkedError);
	});

	it('token tazeyken istek atılmaz', async () => {
		const { manager, http, clock } = await linked();
		clock.advance(200_000);
		expect(await manager.getAccessToken()).toBe('access-1');
		expect(http.calls).toHaveLength(1);
	});

	it('bitişe 60 sn kala yenilenir ve dönen yeni refresh token saklanır', async () => {
		const { manager, http, clock } = await linked(tokenResponse(2), tokenResponse(3));
		clock.advance(241_000);
		expect(await manager.getAccessToken()).toBe('access-2');
		expect(new URLSearchParams(http.calls[1].body).get('refresh_token')).toBe('refresh-1');

		clock.advance(241_000);
		expect(await manager.getAccessToken()).toBe('access-3');
		expect(new URLSearchParams(http.calls[2].body).get('refresh_token')).toBe('refresh-2');
	});

	it('yanıtta refresh token yoksa eskisi korunur', async () => {
		const { manager, http, clock } = await linked(json({ access_token: 'access-2', expires_in: 300 }), tokenResponse(3));
		clock.advance(241_000);
		await manager.getAccessToken();
		clock.advance(241_000);
		await manager.getAccessToken();
		expect(new URLSearchParams(http.calls[2].body).get('refresh_token')).toBe('refresh-1');
	});

	it('eşzamanlı istekler tek bir yenilemeye indirgenir', async () => {
		const { manager, http, clock } = await linked(tokenResponse(2));
		clock.advance(300_000);
		const results = await Promise.all([manager.getAccessToken(), manager.getAccessToken(), manager.getAccessToken()]);
		expect(results).toEqual(['access-2', 'access-2', 'access-2']);
		expect(http.calls).toHaveLength(2);
	});

	it('invalid_grant: token silinir, yeniden yetkilendirme istenir', async () => {
		const { manager, storage, clock } = await linked(json({ error: 'invalid_grant' }, 400));
		clock.advance(300_000);
		await expect(manager.getAccessToken()).rejects.toBeInstanceOf(NotLinkedError);
		expect(storage.map.has('tokens')).toBe(false);
		expect(await manager.status()).toMatchObject({ linked: false, reauthRequired: true });
	});

	it('geçici hata (500): token’lar korunur, sonraki çağrı tekrar dener', async () => {
		const { manager, clock } = await linked(json({}, 500), tokenResponse(2));
		clock.advance(300_000);
		await expect(manager.getAccessToken()).rejects.toMatchObject({ status: 500 });
		expect(await manager.getAccessToken()).toBe('access-2');
	});

	it('401 sonrası: token başka bir istekçe zaten yenilendiyse tekrar yenilemez', async () => {
		const { manager, http, clock } = await linked(tokenResponse(2));
		clock.advance(300_000);
		await manager.getAccessToken();
		expect(await manager.refreshAfterUnauthorized('access-1')).toBe('access-2');
		expect(http.calls).toHaveLength(2);
	});

	it('401 sonrası: aynı token reddedildiyse yeniler', async () => {
		const { manager, http } = await linked(tokenResponse(2));
		expect(await manager.refreshAfterUnauthorized('access-1')).toBe('access-2');
		expect(http.calls).toHaveLength(2);
	});

	it('keepAlive: bağlı değilse istek atmaz, bağlıysa yeniler', async () => {
		const empty = setup();
		expect(await empty.manager.keepAlive()).toBe('not_linked');
		expect(empty.http.calls).toHaveLength(0);

		const { manager, http } = await linked(tokenResponse(2));
		expect(await manager.keepAlive()).toBe('refreshed');
		expect(new URLSearchParams(http.calls[1].body).get('grant_type')).toBe('refresh_token');
	});

	it('status token değerlerini içermez', async () => {
		const { manager } = await linked();
		const serialized = JSON.stringify(await manager.status());
		expect(serialized).not.toContain('access-1');
		expect(serialized).not.toContain('refresh-1');
	});
});
