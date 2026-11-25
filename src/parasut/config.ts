// Kaynak: devhub.parasut.com/openapi.json (Paraşüt API V4 4.1.0) ve /oauth-rehberi.

/** Prod OIDC uçları. Staging Temel pakette yok. */
export const PARASUT_OIDC_BASE = 'https://id.parasut.com/realms/parasut/protocol/openid-connect';
export const PARASUT_AUTHORIZE_URL = `${PARASUT_OIDC_BASE}/auth`;
export const PARASUT_TOKEN_URL = `${PARASUT_OIDC_BASE}/token`;

export const PARASUT_API_BASE = 'https://api.parasut.com/v4';

/**
 * OAuth geri dönüş yolu. Tam redirect URI, /parasut/oauth/start isteğinin
 * geldiği köken + bu yoldan türetilir (ör. https://<worker>.<hesap>.workers.dev/parasut/oauth/callback).
 * Paraşüt bunu başvuruda kayıtlı adresle harfi harfine karşılaştırır ve başvurudan
 * sonra değiştirilemez: Worker'ı her zaman başvuruda kayıtlı alan adından açın.
 */
export const PARASUT_CALLBACK_PATH = '/parasut/oauth/callback';

/** offline_access olmadan refresh token Paraşüt oturumuna bağlı kalır. */
export const PARASUT_SCOPE = 'openid offline_access';

/** Access token'ı bitişinden bu kadar önce yenile (doküman: son 30–60 sn). */
export const ACCESS_TOKEN_REFRESH_SKEW_MS = 60_000;

/** /parasut/oauth/start ile başlatılan yetkilendirmenin geçerlilik süresi. */
export const PENDING_AUTH_TTL_MS = 10 * 60_000;

/** Temel paket: 10 saniyede 10 istek. Paket değişirse burayı güncelleyin. */
export const RATE_LIMIT = { requests: 10, windowMs: 10_000 } as const;

/**
 * Bir Paraşüt isteğinin (retry'lar dahil) harcayabileceği en uzun süre.
 * Webhook işi ctx.waitUntil içinde çalışıyor ve waitUntil yanıttan sonra
 * en fazla 30 sn yaşıyor; bütçe bunun altında kalmalı.
 */
export const REQUEST_BUDGET_MS = 20_000;
