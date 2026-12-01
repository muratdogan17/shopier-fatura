// `wrangler secret put` ile tanımlanan secret'lar. `wrangler types` bunları
// görmediği için (değerler repoda yok) tipleri burada elle ekleniyor.
// Değerler hiçbir zaman koda, wrangler.jsonc'a ya da repoya girmez.

interface WorkerSecrets {
	SHOPIER_PAT: string;
	SHOPIER_WEBHOOK_TOKEN: string;
	PARASUT_CLIENT_ID: string;
	PARASUT_CLIENT_SECRET: string;
	PARASUT_COMPANY_ID: string;
	/** Panel giriş şifresi (/admin/login). Oturum çerezinin imza anahtarı da bundan türetilir. */
	ADMIN_PASSWORD: string;
}

declare namespace Cloudflare {
	interface Env extends WorkerSecrets {}
}
interface Env extends WorkerSecrets {}
