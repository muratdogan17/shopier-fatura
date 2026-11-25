import { ParasutClient } from './client';
import { getTokenStore } from './token-store';

export function createParasutClient(env: Env): ParasutClient {
	const store = getTokenStore(env);
	return new ParasutClient({
		companyId: env.PARASUT_COMPANY_ID,
		tokens: {
			getAccessToken: () => store.getAccessToken(),
			refreshAfterUnauthorized: (rejected) => store.refreshAfterUnauthorized(rejected),
		},
	});
}
