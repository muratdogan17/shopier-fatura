import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
	plugins: [
		cloudflareTest({
			wrangler: { configPath: "./wrangler.jsonc" },
			miniflare: {
				// Yalnızca test değerleri; gerçek secret'lar `wrangler secret` ile tanımlı.
				bindings: {
					ADMIN_PASSWORD: "test-admin-password",
					PARASUT_CLIENT_ID: "test-client-id",
					PARASUT_CLIENT_SECRET: "test-client-secret",
					PARASUT_COMPANY_ID: "115",
					SHOPIER_PAT: "test-shopier-pat",
					SHOPIER_WEBHOOK_TOKEN: "test-webhook-token",
				},
			},
		}),
	],
});
