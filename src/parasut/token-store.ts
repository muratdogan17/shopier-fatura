import { DurableObject } from 'cloudflare:workers';
import { OAuthError } from './oauth';
import { AuthorizationError, TokenManager, type TokenStatus } from './token-manager';

export type CompleteAuthorizationResult = { ok: true } | { ok: false; error: string; message: string };

/** Tüm Worker'ın kullandığı tek token deposunun adı. */
export const TOKEN_STORE_NAME = 'parasut';

/**
 * Paraşüt token'larının tek yazıcısı. Mantık TokenManager'da; bu sınıf yalnızca
 * RPC yüzeyi. Token değerleri yalnızca getAccessToken / refreshAfterUnauthorized
 * ile Worker'a döner, hiçbir zaman HTTP yanıtına ya da loga yazılmaz.
 */
export class ParasutTokenStore extends DurableObject<Env> {
	private readonly manager: TokenManager;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.manager = new TokenManager({
			storage: ctx.storage,
			fetch: (input, init) => fetch(input, init),
			credentials: { clientId: env.PARASUT_CLIENT_ID, clientSecret: env.PARASUT_CLIENT_SECRET },
		});
	}

	startAuthorization(redirectUri: string): Promise<string> {
		return this.manager.startAuthorization(redirectUri);
	}

	/**
	 * Beklenen hatalar (yanlış/süresi dolmuş state, reddedilen code) fırlatılmaz,
	 * sonuç olarak döner; böylece Workers Logs'a "uncaught exception" düşmez.
	 * Hata mesajları kod/durum bilgisi içerir, token ya da code içermez.
	 */
	async completeAuthorization(state: string, code: string): Promise<CompleteAuthorizationResult> {
		try {
			await this.manager.completeAuthorization(state, code);
			return { ok: true };
		} catch (err) {
			if (err instanceof AuthorizationError || err instanceof OAuthError) {
				return { ok: false, error: err.name, message: err.message };
			}
			throw err;
		}
	}

	getAccessToken(): Promise<string> {
		return this.manager.getAccessToken();
	}

	refreshAfterUnauthorized(rejectedAccessToken: string): Promise<string> {
		return this.manager.refreshAfterUnauthorized(rejectedAccessToken);
	}

	keepAlive(): Promise<'refreshed' | 'not_linked'> {
		return this.manager.keepAlive();
	}

	status(): Promise<TokenStatus> {
		return this.manager.status();
	}
}

export function getTokenStore(env: Env): DurableObjectStub<ParasutTokenStore> {
	return env.PARASUT_TOKEN_STORE.getByName(TOKEN_STORE_NAME);
}
