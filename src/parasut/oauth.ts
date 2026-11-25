import { PARASUT_TOKEN_URL } from './config';

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export interface ClientCredentials {
	clientId: string;
	clientSecret: string;
}

export interface TokenResponse {
	access_token: string;
	expires_in: number;
	refresh_token?: string;
	refresh_expires_in?: number;
}

/** Token ucunun döndürdüğü OAuth hatası. Gövde loglanmaz, yalnızca `error` kodu tutulur. */
export class OAuthError extends Error {
	constructor(
		readonly status: number,
		readonly code: string | undefined,
	) {
		super(`Paraşüt token isteği başarısız: HTTP ${status}${code ? ` (${code})` : ''}`);
		this.name = 'OAuthError';
	}

	/** Refresh token artık geçersiz; kullanıcı yeniden yetkilendirmeli. */
	get isInvalidGrant(): boolean {
		return this.status === 400 && this.code === 'invalid_grant';
	}
}

/**
 * Token ucuna form-urlencoded istek atar. Confidential client olduğu için
 * client_secret gövdede gönderilir (doküman: form alanı ya da HTTP Basic).
 */
export async function requestToken(
	fetchFn: FetchFn,
	creds: ClientCredentials,
	params: Record<string, string>,
): Promise<TokenResponse> {
	const body = new URLSearchParams({
		...params,
		client_id: creds.clientId,
		client_secret: creds.clientSecret,
	});

	const res = await fetchFn(PARASUT_TOKEN_URL, {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
		body,
	});

	const json = (await res.json().catch(() => undefined)) as Record<string, unknown> | undefined;

	if (!res.ok) {
		const code = typeof json?.error === 'string' ? json.error : undefined;
		throw new OAuthError(res.status, code);
	}

	if (typeof json?.access_token !== 'string' || typeof json.expires_in !== 'number') {
		throw new OAuthError(res.status, 'malformed_token_response');
	}

	return {
		access_token: json.access_token,
		expires_in: json.expires_in,
		refresh_token: typeof json.refresh_token === 'string' ? json.refresh_token : undefined,
		refresh_expires_in: typeof json.refresh_expires_in === 'number' ? json.refresh_expires_in : undefined,
	};
}
