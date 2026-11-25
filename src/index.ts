import { parseBackfillParams, runBackfill } from './admin/backfill';
import { contactIdsFromOrderRecords, countOrderRecords } from './admin/order-records';
import {
	parseInvoiceFilter,
	renderBackfillFormPage,
	renderBackfillPage,
	renderContactDefaultsPage,
	renderDraftInvoicesPage,
	renderHomePage,
	renderInvoicesPage,
	renderMessagePage,
} from './admin/pages';
import { LINK } from './admin/ui/components';
import { fillMissingContactDefaults } from './customers/fill-defaults';
import type { ContactDefaults } from './customers/normalize';
import { parseVatRate } from './invoices/build';
import { createDraftInvoices } from './invoices/create';
import { buildInvoiceReport } from './invoices/status';
import { PARASUT_CALLBACK_PATH } from './parasut/config';
import { createParasutClient } from './parasut/factory';
import { type CompleteAuthorizationResult, getTokenStore } from './parasut/token-store';
import { isAuthorizedAdmin, isSameOriginPost, unauthorizedResponse } from './security';
import { ShopierClient } from './shopier/client';
import { parseShopierOrder } from './shopier/types';
import { diagnoseWebhook } from './shopier/webhook-diagnose';
import { describeWebhookForLog } from './shopier/webhook-log';
import { runDailySweep } from './automation/daily-sweep';

export { ParasutTokenStore } from './parasut/token-store';

const noStore = { 'Cache-Control': 'no-store' };

function text(body: string, status = 200): Response {
	return new Response(body, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', ...noStore } });
}

function html(body: string, status = 200): Response {
	return new Response(body, {
		status,
		headers: {
			'Content-Type': 'text/html; charset=utf-8',
			'X-Frame-Options': 'DENY',
			// no-referrer KULLANMAYIN: form POST'larında tarayıcı Origin'i "null" gönderir ve
			// CSRF kontrolü kendi formlarımızı reddeder. same-origin dış sitelere referrer sızdırmaz.
			'Referrer-Policy': 'same-origin',
			...noStore,
		},
	});
}

function errorName(err: unknown): string {
	return err instanceof Error ? err.name : typeof err;
}

const notLinkedPage = () =>
	html(
		renderMessagePage(
			'Paraşüt hesabı bağlı değil',
			'warning',
			`Önce Paraşüt hesabını bağlayın: <a class="${LINK}" href="/parasut/oauth/start">/parasut/oauth/start</a>`,
		),
		409,
	);

const sameOrigin = isSameOriginPost;

/** Bugünden 7 gün önce, TR saatine göre YYYY-MM-DD. */
function defaultSince(): string {
	const d = new Date(Date.now() - 7 * 24 * 3600 * 1000);
	return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul' }).format(d);
}

/** GET /parasut/oauth/start: Basic Auth arkasında; Paraşüt giriş ekranına yönlendirir. */
async function parasutOAuthStart(req: Request, url: URL, env: Env): Promise<Response> {
	if (!(await isAuthorizedAdmin(req, env.ADMIN_PASSWORD))) return unauthorizedResponse();
	// Redirect URI isteğin geldiği kökenden: Paraşüt başvurusunda kayıtlı adresle aynı olmalı.
	const redirectUri = new URL(PARASUT_CALLBACK_PATH, url.origin).toString();
	const authorizeUrl = await getTokenStore(env).startAuthorization(redirectUri);
	return new Response(null, { status: 302, headers: { Location: authorizeUrl, ...noStore } });
}

/**
 * GET /parasut/oauth/callback: Paraşüt buraya code ve state ile döner.
 * state yalnızca Basic Auth arkasındaki /start ile üretildiği için callback
 * ayrıca korunmuyor. code ve token değerleri yanıta ya da loga yazılmaz.
 */
async function parasutOAuthCallback(url: URL, env: Env): Promise<Response> {
	const retry = `<a class="${LINK}" href="/parasut/oauth/start">Tekrar deneyin</a>`;
	const oauthError = url.searchParams.get('error');
	if (oauthError) {
		console.warn('parasut.oauth.callback denied', { error: oauthError });
		return html(renderMessagePage('Paraşüt yetkilendirmesi reddedildi', 'error', `Yetkilendirme reddedildi ya da iptal edildi. ${retry}`), 400);
	}
	const code = url.searchParams.get('code');
	const state = url.searchParams.get('state');
	if (!code || !state) return html(renderMessagePage('Eksik parametre', 'error', retry), 400);

	let result: CompleteAuthorizationResult;
	try {
		result = await getTokenStore(env).completeAuthorization(state, code);
	} catch (err) {
		console.error('parasut.oauth.callback failed', { error: errorName(err) });
		return html(renderMessagePage('Paraşüt bağlantısı kurulamadı', 'error', retry), 500);
	}
	if (!result.ok) {
		console.warn('parasut.oauth.callback rejected', { error: result.error, message: result.message });
		return html(renderMessagePage('Paraşüt bağlantısı kurulamadı', 'error', retry), 400);
	}
	console.log('parasut.oauth.callback linked');
	return html(
		renderMessagePage('Paraşüt hesabı bağlandı', 'success', `Bağlantı kuruldu. <a class="${LINK}" href="/admin">Genel duruma dön</a>`),
	);
}

/** GET /parasut/status: Basic Auth arkasında; token değeri içermeyen durum özeti. */
async function parasutStatus(req: Request, env: Env): Promise<Response> {
	if (!(await isAuthorizedAdmin(req, env.ADMIN_PASSWORD))) return unauthorizedResponse();
	const status = await getTokenStore(env).status();
	return Response.json(status, { headers: noStore });
}

/** GET /admin: genel durum. */
async function adminHome(req: Request, env: Env): Promise<Response> {
	if (!(await isAuthorizedAdmin(req, env.ADMIN_PASSWORD))) return unauthorizedResponse();
	const [status, processed] = await Promise.all([getTokenStore(env).status(), countOrderRecords(env.TOKENS)]);
	return html(renderHomePage(status, processed));
}

/** GET /admin/invoices: ödenmiş siparişlerin Paraşüt fatura durumu (yalnızca okuma). */
async function adminInvoices(req: Request, url: URL, env: Env): Promise<Response> {
	if (!(await isAuthorizedAdmin(req, env.ADMIN_PASSWORD))) return unauthorizedResponse();
	const filter = parseInvoiceFilter(url.searchParams.get('durum'));
	const rawSince = url.searchParams.get('since') || undefined;
	if (rawSince && !/^\d{4}-\d{2}-\d{2}$/.test(rawSince)) {
		return html(renderMessagePage('Geçersiz istek', 'error', 'since=YYYY-MM-DD olmalı'), 400);
	}
	if (!(await getTokenStore(env).status()).linked) return notLinkedPage();

	const shopier = new ShopierClient({ pat: env.SHOPIER_PAT });
	const rows = await buildInvoiceReport(
		{ listOrders: () => shopier.listAllOrders(), kv: env.TOKENS, parasut: createParasutClient(env) },
		rawSince,
	);
	const counts: Record<string, number> = {};
	for (const r of rows) counts[r.state] = (counts[r.state] ?? 0) + 1;
	console.log('admin.invoices', { since: rawSince ?? null, counts, errors: rows.filter((r) => r.state === 'error').map((r) => ({ orderId: r.orderId, error: r.error })) });
	return html(renderInvoicesPage(rows, filter, rawSince));
}

/**
 * /admin/invoices/create (Faz 1b): faturası olmayan siparişler için TASLAK satış
 * faturası. GET önizleme, POST oluşturma (only=<siparişId> ile tek sipariş).
 */
async function adminCreateInvoices(req: Request, url: URL, env: Env): Promise<Response> {
	if (!(await isAuthorizedAdmin(req, env.ADMIN_PASSWORD))) return unauthorizedResponse();
	const apply = req.method === 'POST';
	let only: string | undefined;
	if (apply) {
		if (!sameOrigin(req, url)) return text('Geçersiz köken.', 403);
		const raw = (await req.formData()).get('only');
		if (typeof raw === 'string' && raw) {
			if (!/^\d+$/.test(raw)) return html(renderMessagePage('Geçersiz sipariş ID', 'error', ''), 400);
			only = raw;
		}
	}
	const vatRate = parseVatRate(env.VAT_RATE);
	if (vatRate === null) return text('VAT_RATE geçersiz (ör. "20").', 500);
	if (!(await getTokenStore(env).status()).linked) return notLinkedPage();

	const rawOrders = await new ShopierClient({ pat: env.SHOPIER_PAT }).listAllOrders();
	const result = await createDraftInvoices({ rawOrders, kv: env.TOKENS, parasut: createParasutClient(env), vatRate }, { apply, only });
	console.log('admin.invoices.create', {
		apply,
		only: only ?? null,
		alreadyInvoiced: result.alreadyInvoiced,
		remaining: result.remaining,
		outcomes: result.outcomes.map((o) => ({
			orderId: o.orderId,
			action: o.action,
			...('invoiceId' in o ? { invoiceId: o.invoiceId } : {}),
			...('totalMatches' in o ? { totalMatches: o.totalMatches } : {}),
			...('reason' in o ? { reason: o.reason } : {}),
			...('error' in o ? { error: o.error } : {}),
		})),
	});
	return html(renderDraftInvoicesPage(result, apply, vatRate));
}

/**
 * /admin/backfill: GET (since yoksa form, varsa deneme), POST gerçek çalıştırma.
 */
async function adminBackfill(req: Request, url: URL, env: Env): Promise<Response> {
	if (!(await isAuthorizedAdmin(req, env.ADMIN_PASSWORD))) return unauthorizedResponse();

	const dryRun = req.method === 'GET';
	if (dryRun && !url.searchParams.has('since')) return html(renderBackfillFormPage(defaultSince()));

	let input = url.searchParams;
	if (!dryRun) {
		if (!sameOrigin(req, url)) return text('Geçersiz köken.', 403);
		input = new URLSearchParams((await req.formData()) as unknown as Record<string, string>);
	}
	const params = parseBackfillParams(input, dryRun);
	if ('error' in params) return html(renderMessagePage('Geçersiz istek', 'error', params.error), 400);

	if (!(await getTokenStore(env).status()).linked) return notLinkedPage();

	const shopier = new ShopierClient({ pat: env.SHOPIER_PAT });
	const result = await runBackfill(params, {
		listOrders: () => shopier.listAllOrders(),
		kv: env.TOKENS,
		parasut: createParasutClient(env),
		contactDefaults: contactDefaultsFromEnv(env),
	});
	console.log('admin.backfill', {
		dryRun,
		since: params.since,
		matched: result.matched,
		remaining: result.remaining,
		outcomes: result.outcomes.map((o) => ({ orderId: o.orderId, action: o.action, ...('error' in o ? { error: o.error } : {}) })),
	});
	return html(renderBackfillPage(result));
}

/** wrangler var'larından müşteri varsayılanları (tek yerden). */
function contactDefaultsFromEnv(env: Env): ContactDefaults {
	return { taxNumber: env.DEFAULT_TAX_NUMBER, city: env.DEFAULT_CITY, district: env.DEFAULT_DISTRICT };
}

/**
 * /admin/contacts/defaults: siparişlere bağlı müşterilerde eksik TCKN/VKN ve
 * (ikisi de boşsa) il/ilçeyi varsayılanlarla tamamlar. GET deneme, POST gerçek
 * (only=<id> ile tek kayıt).
 */
async function adminContactDefaults(req: Request, url: URL, env: Env): Promise<Response> {
	if (!(await isAuthorizedAdmin(req, env.ADMIN_PASSWORD))) return unauthorizedResponse();
	const apply = req.method === 'POST';
	let only: string | undefined;
	if (apply) {
		if (!sameOrigin(req, url)) return text('Geçersiz köken.', 403);
		const form = await req.formData();
		const raw = form.get('only');
		if (typeof raw === 'string' && raw) {
			if (!/^\d+$/.test(raw)) return html(renderMessagePage('Geçersiz contact ID', 'error', ''), 400);
			only = raw;
		}
	}
	const defaults = contactDefaultsFromEnv(env);
	if (!/^\d{11}$/.test(defaults.taxNumber ?? '')) return text('DEFAULT_TAX_NUMBER 11 haneli olmalı.', 500);
	if (!defaults.city?.trim() || !defaults.district?.trim()) return text('DEFAULT_CITY ve DEFAULT_DISTRICT tanımlı olmalı.', 500);
	if (!(await getTokenStore(env).status()).linked) return notLinkedPage();

	const contactIds = await contactIdsFromOrderRecords(env.TOKENS);
	const outcomes = await fillMissingContactDefaults(contactIds, defaults, createParasutClient(env), { apply, only });
	console.log('admin.contact_defaults', { apply, only, outcomes });
	return html(renderContactDefaultsPage(outcomes, apply, defaults));
}

/**
 * POST /shopier/webhook, Aşama 1 (teşhis). İmza encoding'i ve payload şekli
 * TEYİT EDİLMEDİ; hiçbir işlem yapılmaz, her zaman 200 dönülür. Loga yalnızca
 * alan yolları, hangi imza biçiminin tuttuğu ve GET /orders/{id} HTTP durumu yazılır.
 */
async function shopierWebhook(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
	const rawBody = new Uint8Array(await req.arrayBuffer());
	const headers = new Headers(req.headers);
	console.log('shopier.webhook.received', describeWebhookForLog(headers, new TextDecoder().decode(rawBody)));
	const shopier = new ShopierClient({ pat: env.SHOPIER_PAT });
	ctx.waitUntil(
		diagnoseWebhook(rawBody, headers, {
			token: env.SHOPIER_WEBHOOK_TOKEN,
			getOrder: (id) => shopier.getOrder(id),
			parseOrder: parseShopierOrder,
		})
			.then((d) => console.log('shopier.webhook.diagnosis', d))
			.catch((err: unknown) => console.error('shopier.webhook.diagnosis failed', { error: errorName(err) })),
	);
	return new Response('ok');
}

/** Günlük cron: son günlerin faturası olmayan siparişleri için 1a + 1b. */
async function dailySweep(env: Env): Promise<void> {
	if (!(await getTokenStore(env).status()).linked) {
		console.warn('sweep.skipped', { reason: 'parasut_not_linked' });
		return;
	}
	const vatRate = parseVatRate(env.VAT_RATE);
	if (vatRate === null) {
		console.error('sweep.skipped', { reason: 'invalid_vat_rate' });
		return;
	}
	const shopier = new ShopierClient({ pat: env.SHOPIER_PAT });
	const summary = await runDailySweep({
		listOrders: () => shopier.listAllOrders(),
		kv: env.TOKENS,
		parasut: createParasutClient(env),
		vatRate,
		contactDefaults: contactDefaultsFromEnv(env),
	});
	console.log('sweep.done', summary);
}

/** wrangler.jsonc → triggers.crons ile aynı olmalı. */
export const CRON_KEEPALIVE = '0 3 * * 1';
export const CRON_DAILY_SWEEP = '0 5 * * *';

export default {
	async fetch(req, env, ctx): Promise<Response> {
		const url = new URL(req.url);
		const path = url.pathname.replace(/\/+$/, '') || '/';

		if (req.method === 'GET') {
			if (path === '/parasut/oauth/start') return parasutOAuthStart(req, url, env);
			if (path === PARASUT_CALLBACK_PATH) return parasutOAuthCallback(url, env);
			if (path === '/parasut/status') return parasutStatus(req, env);
			if (path === '/admin') return adminHome(req, env);
			if (path === '/admin/invoices') return adminInvoices(req, url, env);
		}
		if (path === '/admin/invoices/create' && (req.method === 'GET' || req.method === 'POST')) {
			return adminCreateInvoices(req, url, env);
		}
		if (path === '/admin/backfill' && (req.method === 'GET' || req.method === 'POST')) {
			return adminBackfill(req, url, env);
		}
		if (path === '/admin/contacts/defaults' && (req.method === 'GET' || req.method === 'POST')) {
			return adminContactDefaults(req, url, env);
		}
		// Eski adres (TCKN güncelleme) yeni sayfaya yönlenir.
		if (path === '/admin/contacts/tax-number' && req.method === 'GET') {
			return new Response(null, { status: 301, headers: { Location: '/admin/contacts/defaults' } });
		}

		if (path === '/shopier/webhook' && req.method === 'POST') return shopierWebhook(req, env, ctx);
		return new Response('not found', { status: 404 });
	},

	async scheduled(controller, env, ctx): Promise<void> {
		if (controller.cron === CRON_DAILY_SWEEP) {
			ctx.waitUntil(dailySweep(env).catch((err: unknown) => console.error('sweep.failed', { error: errorName(err) })));
			return;
		}
		ctx.waitUntil(
			getTokenStore(env)
				.keepAlive()
				.then((result) => console.log('parasut.token.keepalive', { result }))
				.catch((err: unknown) => console.error('parasut.token.keepalive failed', { error: errorName(err) })),
		);
	},
} satisfies ExportedHandler<Env>;
