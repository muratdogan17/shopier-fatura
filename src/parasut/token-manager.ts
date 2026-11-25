import { ACCESS_TOKEN_REFRESH_SKEW_MS, PARASUT_AUTHORIZE_URL, PARASUT_SCOPE, PENDING_AUTH_TTL_MS } from './config';
import { type ClientCredentials, type FetchFn, OAuthError, requestToken, type TokenResponse } from './oauth';
import { codeChallengeS256, randomUrlSafeString } from './pkce';
import { timingSafeEqualString } from '../security';

/** DurableObjectStorage'ın kullandığımız async KV alt kümesi (testte Map ile taklit edilir). */
export interface TokenStorage {
	get<T>(key: string): Promise<T | undefined>;
	put<T>(key: string, value: T): Promise<void>;
	delete(key: string): Promise<boolean>;
}

interface TokenState {
	accessToken: string;
	accessExpiresAt: number;
	refreshToken: string;
	refreshExpiresAt: number | null;
	obtainedAt: number;
}

interface PendingAuth {
	state: string;
	codeVerifier: string;
	/** Yetkilendirmede gönderilen redirect URI; token isteğinde aynısı gönderilmeli. */
	redirectUri: string;
	expiresAt: number;
}

export interface TokenStatus {
	linked: boolean;
	reauthRequired: boolean;
	accessExpiresAt: number | null;
	refreshExpiresAt: number | null;
	lastTokenAt: number | null;
}

const KEY_TOKENS = 'tokens';
const KEY_PENDING = 'pending_auth';
const KEY_REAUTH = 'reauth_required';

/** Paraşüt bağlı değil ya da refresh token düştü: /parasut/oauth/start ile yeniden bağlanmalı. */
export class NotLinkedError extends Error {
	constructor(message = 'Paraşüt hesabı bağlı değil; /parasut/oauth/start ile yetkilendirin') {
		super(message);
		this.name = 'NotLinkedError';
	}
}

export class AuthorizationError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'AuthorizationError';
	}
}

export interface TokenManagerDeps {
	storage: TokenStorage;
	fetch: FetchFn;
	credentials: ClientCredentials;
	now?: () => number;
}

/**
 * Paraşüt OAuth token yaşam döngüsü. Tek bir Durable Object içinde çalışır;
 * yenilemeler `inflight` ile tek isteğe indirgenir, çünkü refresh token her
 * yenilemede değişiyor ve aynı refresh token iki kez kullanılırsa ikinci
 * istek invalid_grant alabilir.
 */
export class TokenManager {
	private inflight: Promise<string> | undefined;
	private readonly now: () => number;

	constructor(private readonly deps: TokenManagerDeps) {
		this.now = deps.now ?? Date.now;
	}

	/**
	 * Yeni state + PKCE verifier üretir, saklar ve Paraşüt yetkilendirme URL'ini döner.
	 * redirectUri: Paraşüt başvurusunda kayıtlı geri dönüş adresi (istek kökeninden türetilir).
	 */
	async startAuthorization(redirectUri: string): Promise<string> {
		const pending: PendingAuth = {
			state: randomUrlSafeString(),
			codeVerifier: randomUrlSafeString(48),
			redirectUri,
			expiresAt: this.now() + PENDING_AUTH_TTL_MS,
		};
		await this.deps.storage.put(KEY_PENDING, pending);

		const url = new URL(PARASUT_AUTHORIZE_URL);
		url.search = new URLSearchParams({
			client_id: this.deps.credentials.clientId,
			redirect_uri: redirectUri,
			response_type: 'code',
			scope: PARASUT_SCOPE,
			state: pending.state,
			code_challenge: await codeChallengeS256(pending.codeVerifier),
			code_challenge_method: 'S256',
			kc_idp_hint: 'parasut',
		}).toString();
		return url.toString();
	}

	/** Callback'ten gelen code'u token'a çevirir. state tek kullanımlıktır. */
	async completeAuthorization(state: string, code: string): Promise<void> {
		const pending = await this.deps.storage.get<PendingAuth>(KEY_PENDING);
		if (!pending) throw new AuthorizationError('Bekleyen yetkilendirme yok');
		if (!(await timingSafeEqualString(state, pending.state))) {
			throw new AuthorizationError('state eşleşmedi');
		}
		// Eşleşti: tekrar kullanılamasın diye exchange'den önce sil.
		await this.deps.storage.delete(KEY_PENDING);
		if (this.now() > pending.expiresAt) throw new AuthorizationError('Yetkilendirmenin süresi doldu');
		if (!pending.redirectUri) throw new AuthorizationError('Yetkilendirme kaydında redirect URI yok; yeniden başlatın');

		const res = await requestToken(this.deps.fetch, this.deps.credentials, {
			grant_type: 'authorization_code',
			code,
			redirect_uri: pending.redirectUri,
			code_verifier: pending.codeVerifier,
		});
		if (!res.refresh_token) {
			throw new AuthorizationError('Token yanıtında refresh_token yok (offline_access verilmedi mi?)');
		}
		await this.save(res, res.refresh_token);
		await this.deps.storage.delete(KEY_REAUTH);
	}

	/** Geçerli bir access token döner; bitmek üzereyse önce yeniler. */
	async getAccessToken(): Promise<string> {
		const tokens = await this.load();
		if (tokens.accessExpiresAt - ACCESS_TOKEN_REFRESH_SKEW_MS > this.now()) {
			return tokens.accessToken;
		}
		return this.refresh();
	}

	/**
	 * API beklenmedik 401 döndüğünde çağrılır. Reddedilen token zaten
	 * değiştiyse (başka bir istek yenilemiş) yeniden yenilemeden yenisini döner.
	 */
	async refreshAfterUnauthorized(rejectedAccessToken: string): Promise<string> {
		const tokens = await this.load();
		if (tokens.accessToken !== rejectedAccessToken) return tokens.accessToken;
		return this.refresh();
	}

	/** Cron: refresh token'ın 30 günlük süresi sıfırlansın diye yeniler. */
	async keepAlive(): Promise<'refreshed' | 'not_linked'> {
		if (!(await this.deps.storage.get<TokenState>(KEY_TOKENS))) return 'not_linked';
		await this.refresh();
		return 'refreshed';
	}

	/** Token değerlerini içermeyen durum özeti. */
	async status(): Promise<TokenStatus> {
		const tokens = await this.deps.storage.get<TokenState>(KEY_TOKENS);
		return {
			linked: Boolean(tokens),
			reauthRequired: Boolean(await this.deps.storage.get<boolean>(KEY_REAUTH)),
			accessExpiresAt: tokens?.accessExpiresAt ?? null,
			refreshExpiresAt: tokens?.refreshExpiresAt ?? null,
			lastTokenAt: tokens?.obtainedAt ?? null,
		};
	}

	private refresh(): Promise<string> {
		this.inflight ??= this.doRefresh().finally(() => {
			this.inflight = undefined;
		});
		return this.inflight;
	}

	private async doRefresh(): Promise<string> {
		const current = await this.load();
		let res: TokenResponse;
		try {
			res = await requestToken(this.deps.fetch, this.deps.credentials, {
				grant_type: 'refresh_token',
				refresh_token: current.refreshToken,
			});
		} catch (err) {
			if (err instanceof OAuthError && err.isInvalidGrant) {
				await this.deps.storage.delete(KEY_TOKENS);
				await this.deps.storage.put(KEY_REAUTH, true);
				throw new NotLinkedError('Paraşüt refresh token geçersiz; /parasut/oauth/start ile yeniden yetkilendirin');
			}
			// Geçici hata: mevcut token'lar korunur.
			throw err;
		}
		// Doküman: yanıtta "genellikle" yeni refresh token gelir; gelmezse eskisi geçerli.
		const next = await this.save(res, res.refresh_token ?? current.refreshToken);
		return next.accessToken;
	}

	private async load(): Promise<TokenState> {
		const tokens = await this.deps.storage.get<TokenState>(KEY_TOKENS);
		if (!tokens) throw new NotLinkedError();
		return tokens;
	}

	private async save(res: TokenResponse, refreshToken: string): Promise<TokenState> {
		const now = this.now();
		const next: TokenState = {
			accessToken: res.access_token,
			accessExpiresAt: now + res.expires_in * 1000,
			refreshToken,
			refreshExpiresAt: res.refresh_expires_in !== undefined ? now + res.refresh_expires_in * 1000 : null,
			obtainedAt: now,
		};
		await this.deps.storage.put(KEY_TOKENS, next);
		return next;
	}
}
