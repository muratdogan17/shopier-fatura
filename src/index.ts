import { parseBackfillParams, runBackfill } from './admin/backfill';
import { contactIdsFromOrderRecords, countOrderRecords } from './admin/order-records';
import {
	parseInvoiceFilter,
	renderBackfillFormPage,
	renderBackfillPage,
	renderContactDefaultsPage,
	renderContactReviewPage,
	renderDraftInvoicesPage,
	renderHomePage,
	renderInvoicesPage,
	renderLoginPage,
	renderMessagePage,
	parasutContactLink,
	parasutInvoiceLink,
} from './admin/pages';
import { esc, LINK } from './admin/ui/components';
import { orderNames } from './admin/names';
import { fillMissingContactDefaults, readCompleteContacts, rememberCompleteContacts } from './customers/fill-defaults';
import { decideReview, listPendingReviews, type ReviewDecision } from './customers/review';
import { markOrderInvoiced, unmarkOrderInvoiced } from './invoices/mark';
import type { ContactDefaults } from './customers/normalize';
import { parseVatRate } from './invoices/build';
import { createDraftInvoices } from './invoices/create';
import { buildInvoiceReport } from './invoices/status';
import { PARASUT_CALLBACK_PATH } from './parasut/config';
import { createParasutClient } from './parasut/factory';
import type { HttpMethod, RequestOptions } from './parasut/client';
import type { ParasutRequester } from './customers/sync';
import { type CompleteAuthorizationResult, getTokenStore } from './parasut/token-store';
import { isAdminPassword, isAuthorizedAdmin, isSameOriginPost, unauthorizedResponse } from './security';
import { clearSessionCookieHeader, createSessionToken, safeNext, sessionCookieHeader } from './admin/session';
import { ShopierClient } from './shopier/client';
import { DEFAULT_RANGE_DAYS, isIsoDate, parseSince, rangeView, trDateDaysAgo } from './dates';
import type { ContactReview } from './customers/sync';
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

/** Sayfa loglarına Paraşüt istek sayısı yazmak için sayan sarmalayıcı (yavaşlık teşhisi). */
function countingParasut(client: ParasutRequester): ParasutRequester & { count: () => number } {
	let n = 0;
	return {
		request<T>(method: HttpMethod, path: string, opts?: RequestOptions): Promise<T> {
			n++;
			return client.request<T>(method, path, opts);
		},
		count: () => n,
	};
}

/** Bekleyen kararların ad soyadları: en eski bekleyen siparişin gününden itibaren Shopier listesi. */
async function reviewNames(shopier: ShopierClient, reviews: ContactReview[]): Promise<Map<string, string>> {
	if (!reviews.length) return new Map();
	const since = reviews.map((r) => r.orderDate).sort()[0];
	return orderNames((await shopier.listOrdersInRange({ since })).orders);
}

/**
 * GET/POST /admin/login: şifre doğrulanınca imzalı oturum çerezi verir.
 * Şifre ve çerez değeri loglanmaz; yalnızca sonuç.
 */
async function adminLogin(req: Request, url: URL, env: Env): Promise<Response> {
	if (req.method === 'GET') {
		const next = safeNext(url.searchParams.get('next'), url.origin);
		if (await isAuthorizedAdmin(req, env.ADMIN_PASSWORD)) return redirect(next);
		return html(renderLoginPage({ next, loggedOut: url.searchParams.has('cikis'), error: env.ADMIN_PASSWORD ? undefined : 'not_configured' }));
	}
	// Login CSRF: başka siteden gelen form ile oturum açtırılmasın.
	if (!sameOrigin(req, url)) return text('Geçersiz köken.', 403);
	const form = await req.formData();
	const next = safeNext(String(form.get('next') ?? ''), url.origin);
	if (!env.ADMIN_PASSWORD) return html(renderLoginPage({ next, error: 'not_configured' }), 503);
	if (!(await isAdminPassword(String(form.get('password') ?? ''), env.ADMIN_PASSWORD))) {
		console.warn('admin.login', { result: 'wrong_password' });
		return html(renderLoginPage({ next, error: 'wrong_password' }), 401);
	}
	console.log('admin.login', { result: 'ok' });
	const token = await createSessionToken(env.ADMIN_PASSWORD, Date.now());
	return redirect(next, { 'Set-Cookie': sessionCookieHeader(token) });
}

/** POST /admin/logout: çerezi siler. Oturumsuz da çalışır. */
function adminLogout(req: Request, url: URL): Response {
	if (!sameOrigin(req, url)) return text('Geçersiz köken.', 403);
	return redirect('/admin/login?cikis=1', { 'Set-Cookie': clearSessionCookieHeader() });
}

/** 303: POST'tan sonra tarayıcı hedefi GET ile açar. */
function redirect(location: string, headers: Record<string, string> = {}): Response {
	return new Response(null, { status: 303, headers: { Location: location, ...noStore, ...headers } });
}

/** GET /parasut/oauth/start: panel oturumu gerekir; Paraşüt giriş ekranına yönlendirir. */
async function parasutOAuthStart(req: Request, url: URL, env: Env): Promise<Response> {
	if (!(await isAuthorizedAdmin(req, env.ADMIN_PASSWORD))) return unauthorizedResponse(req);
	// Redirect URI isteğin geldiği kökenden: Paraşüt başvurusunda kayıtlı adresle aynı olmalı.
	const redirectUri = new URL(PARASUT_CALLBACK_PATH, url.origin).toString();
	const authorizeUrl = await getTokenStore(env).startAuthorization(redirectUri);
	return new Response(null, { status: 302, headers: { Location: authorizeUrl, ...noStore } });
}

/**
 * GET /parasut/oauth/callback: Paraşüt buraya code ve state ile döner.
 * state yalnızca oturum gerektiren /start ile üretildiği için callback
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

/** GET /parasut/status: panel oturumu gerekir; token değeri içermeyen durum özeti. */
async function parasutStatus(req: Request, env: Env): Promise<Response> {
	if (!(await isAuthorizedAdmin(req, env.ADMIN_PASSWORD))) return unauthorizedResponse(req);
	const status = await getTokenStore(env).status();
	return Response.json(status, { headers: noStore });
}

/** GET /admin: genel durum. */
async function adminHome(req: Request, env: Env): Promise<Response> {
	if (!(await isAuthorizedAdmin(req, env.ADMIN_PASSWORD))) return unauthorizedResponse(req);
	const [status, processed] = await Promise.all([getTokenStore(env).status(), countOrderRecords(env.TOKENS)]);
	return html(renderHomePage(status, processed));
}

/** GET /admin/invoices: ödenmiş siparişlerin Paraşüt fatura durumu (yalnızca okuma). */
async function adminInvoices(req: Request, url: URL, env: Env): Promise<Response> {
	if (!(await isAuthorizedAdmin(req, env.ADMIN_PASSWORD))) return unauthorizedResponse(req);
	const filter = parseInvoiceFilter(url.searchParams.get('durum'));
	const now = new Date();
	const parsedSince = parseSince(url.searchParams.get('since'), now);
	if ('error' in parsedSince) return html(renderMessagePage('Geçersiz istek', 'error', esc(parsedSince.error)), 400);
	const { since } = parsedSince;
	if (!(await getTokenStore(env).status()).linked) return notLinkedPage();

	const started = Date.now();
	const list = await new ShopierClient({ pat: env.SHOPIER_PAT }).listOrdersInRange({ since });
	const rawOrders = list.orders;
	const shopierMs = Date.now() - started;
	const parasut = countingParasut(createParasutClient(env));
	const rows = await buildInvoiceReport({ listOrders: async () => rawOrders, kv: env.TOKENS, parasut }, since);
	const counts: Record<string, number> = {};
	for (const r of rows) counts[r.state] = (counts[r.state] ?? 0) + 1;
	console.log('admin.invoices', { since, truncated: list.truncated, ms: Date.now() - started, shopierMs, parasutRequests: parasut.count(), counts, errors: rows.filter((r) => r.state === 'error').map((r) => ({ orderId: r.orderId, error: r.error })) });
	return html(renderInvoicesPage(rows, filter, since, orderNames(rawOrders), env.PARASUT_COMPANY_ID, rangeView(since, now, list.truncated)));
}

/**
 * /admin/invoices/create (Faz 1b): faturası olmayan siparişler için TASLAK satış
 * faturası. GET önizleme, POST oluşturma (only=<siparişId> ile tek sipariş).
 */
async function adminCreateInvoices(req: Request, url: URL, env: Env): Promise<Response> {
	if (!(await isAuthorizedAdmin(req, env.ADMIN_PASSWORD))) return unauthorizedResponse(req);
	const apply = req.method === 'POST';
	let only: string | undefined;
	let rawSince = url.searchParams.get('since');
	if (apply) {
		if (!sameOrigin(req, url)) return text('Geçersiz köken.', 403);
		const form = await req.formData();
		const raw = form.get('only');
		if (typeof raw === 'string' && raw) {
			if (!/^\d+$/.test(raw)) return html(renderMessagePage('Geçersiz sipariş ID', 'error', ''), 400);
			only = raw;
		}
		const formSince = form.get('since');
		rawSince = typeof formSince === 'string' ? formSince : null;
	}
	const now = new Date();
	const parsedSince = parseSince(rawSince, now);
	if ('error' in parsedSince) return html(renderMessagePage('Geçersiz istek', 'error', esc(parsedSince.error)), 400);
	const { since } = parsedSince;
	const vatRate = parseVatRate(env.VAT_RATE);
	if (vatRate === null) return text('VAT_RATE geçersiz (ör. "20").', 500);
	if (!(await getTokenStore(env).status()).linked) return notLinkedPage();

	const started = Date.now();
	const list = await new ShopierClient({ pat: env.SHOPIER_PAT }).listOrdersInRange({ since });
	const rawOrders = list.orders;
	const parasut = countingParasut(createParasutClient(env));
	const result = await createDraftInvoices({ rawOrders, kv: env.TOKENS, parasut, vatRate }, { apply, only });
	console.log('admin.invoices.create', {
		apply,
		since,
		truncated: list.truncated,
		ms: Date.now() - started,
		parasutRequests: parasut.count(),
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
	return html(renderDraftInvoicesPage(result, apply, vatRate, orderNames(rawOrders), env.PARASUT_COMPANY_ID, rangeView(since, now, list.truncated)));
}

/**
 * /admin/backfill: GET (since yoksa form, varsa deneme), POST gerçek çalıştırma.
 */
async function adminBackfill(req: Request, url: URL, env: Env): Promise<Response> {
	if (!(await isAuthorizedAdmin(req, env.ADMIN_PASSWORD))) return unauthorizedResponse(req);

	const dryRun = req.method === 'GET';
	const now = new Date();
	if (dryRun && !url.searchParams.has('since')) {
		const since = trDateDaysAgo(now, DEFAULT_RANGE_DAYS);
		return html(renderBackfillFormPage(since, rangeView(since, now)));
	}

	let input = url.searchParams;
	if (!dryRun) {
		if (!sameOrigin(req, url)) return text('Geçersiz köken.', 403);
		input = new URLSearchParams((await req.formData()) as unknown as Record<string, string>);
	}
	const params = parseBackfillParams(input, dryRun);
	if ('error' in params) return html(renderMessagePage('Geçersiz istek', 'error', params.error), 400);

	if (!(await getTokenStore(env).status()).linked) return notLinkedPage();

	const started = Date.now();
	const list = await new ShopierClient({ pat: env.SHOPIER_PAT }).listOrdersInRange({ since: params.since });
	const rawOrders = list.orders;
	const parasut = countingParasut(createParasutClient(env));
	const result = await runBackfill(params, {
		listOrders: async () => rawOrders,
		kv: env.TOKENS,
		parasut,
		contactDefaults: contactDefaultsFromEnv(env),
	});
	console.log('admin.backfill', {
		dryRun,
		ms: Date.now() - started,
		parasutRequests: parasut.count(),
		since: params.since,
		truncated: list.truncated,
		matched: result.matched,
		remaining: result.remaining,
		outcomes: result.outcomes.map((o) => ({ orderId: o.orderId, action: o.action, ...('error' in o ? { error: o.error } : {}) })),
	});
	return html(renderBackfillPage(result, orderNames(rawOrders), env.PARASUT_COMPANY_ID, rangeView(params.since, now, list.truncated)));
}

const backToInvoices = `<a class="${LINK}" href="/admin/invoices">Fatura durumuna dön</a>`;

/**
 * POST /admin/invoices/mark: siparişi Paraşüt fatura ID'siyle elle "faturalı"
 * işaretler (fatura Paraşüt'ten okunup doğrulanır) ya da işareti kaldırır.
 */
async function adminMarkInvoice(req: Request, url: URL, env: Env): Promise<Response> {
	if (!(await isAuthorizedAdmin(req, env.ADMIN_PASSWORD))) return unauthorizedResponse(req);
	if (!sameOrigin(req, url)) return text('Geçersiz köken.', 403);
	const form = await req.formData();
	const orderId = form.get('order');
	if (typeof orderId !== 'string' || !/^\d+$/.test(orderId)) return html(renderMessagePage('Geçersiz sipariş ID', 'error', backToInvoices), 400);

	if (form.get('unmark') === '1') {
		const removed = await unmarkOrderInvoiced(orderId, env.TOKENS);
		console.log('admin.invoices.unmark', { orderId, removed });
		return html(
			removed
				? renderMessagePage('İşaret kaldırıldı', 'success', `${esc(orderId)} numaralı sipariş yeniden fatura eşleştirmesine giriyor. ${backToInvoices}`)
				: renderMessagePage('İşaret bulunamadı', 'warning', backToInvoices),
		);
	}

	const invoiceId = form.get('invoice');
	if (typeof invoiceId !== 'string' || !/^\d{1,15}$/.test(invoiceId.trim())) {
		return html(renderMessagePage('Geçersiz fatura ID', 'error', `Paraşüt fatura ID'si yalnızca rakam olmalı. ${backToInvoices}`), 400);
	}
	const orderDate = form.get('date');
	if (typeof orderDate !== 'string' || !isIsoDate(orderDate)) {
		return html(renderMessagePage('Sipariş tarihi eksik', 'error', `Fatura durumu sayfasını yenileyip tekrar deneyin. ${backToInvoices}`), 400);
	}
	if (!(await getTokenStore(env).status()).linked) return notLinkedPage();

	// Yalnızca siparişin günü istenir: tarihsiz Shopier listesi son 60 günle sınırlı.
	const { orders } = await new ShopierClient({ pat: env.SHOPIER_PAT }).listOrdersInRange({ since: orderDate, until: orderDate });
	const raw = orders.find((r) => String((r as { id?: unknown })?.id) === orderId);
	const parsed = raw ? parseShopierOrder(raw) : null;
	if (!parsed?.ok || parsed.order.paymentStatus !== 'paid') {
		return html(renderMessagePage("Sipariş Shopier'de bulunamadı", 'error', `Ödenmiş bir sipariş olmalı. ${backToInvoices}`), 404);
	}
	const result = await markOrderInvoiced({ id: orderId, total: parsed.order.totals.total }, invoiceId.trim(), {
		kv: env.TOKENS,
		parasut: createParasutClient(env),
	});
	console.log('admin.invoices.mark', { orderId, invoiceId: invoiceId.trim(), ...(result.ok ? { ok: true } : { ok: false, reason: result.reason }) });
	return html(
		result.ok
			? renderMessagePage('Faturalı olarak işaretlendi', 'success', `${esc(orderId)} → ${parasutInvoiceLink(env.PARASUT_COMPANY_ID, result.invoiceId, `Paraşüt faturası ${result.invoiceNo ? `${esc(result.invoiceNo)} · ` : ''}#${esc(result.invoiceId)}`)}. ${backToInvoices}`)
			: renderMessagePage('İşaretlenmedi', 'error', `${esc(result.detail)}. ${backToInvoices}`),
		result.ok ? 200 : 422,
	);
}

/**
 * /admin/contacts/review: ad soyadı tutan ama e-postası tutmayan siparişler.
 * GET liste, POST karar (decision=link&contact=<id> ya da decision=create).
 */
async function adminContactReview(req: Request, url: URL, env: Env): Promise<Response> {
	if (!(await isAuthorizedAdmin(req, env.ADMIN_PASSWORD))) return unauthorizedResponse(req);
	const shopier = new ShopierClient({ pat: env.SHOPIER_PAT });
	if (req.method === 'GET') {
		const reviews = await listPendingReviews(env.TOKENS);
		// Ad soyad için Shopier'e yalnızca bekleyen karar varsa gidilir.
		return html(renderContactReviewPage(reviews, undefined, await reviewNames(shopier, reviews), env.PARASUT_COMPANY_ID));
	}

	if (!sameOrigin(req, url)) return text('Geçersiz köken.', 403);
	const form = await req.formData();
	const orderId = form.get('order');
	const kind = form.get('decision');
	const contact = form.get('contact');
	if (typeof orderId !== 'string' || !/^\d+$/.test(orderId)) return html(renderMessagePage('Geçersiz sipariş ID', 'error', ''), 400);
	let decision: ReviewDecision;
	if (kind === 'create') decision = { kind: 'create' };
	else if (kind === 'link' && typeof contact === 'string' && /^\d+$/.test(contact)) decision = { kind: 'link', contactId: contact };
	else return html(renderMessagePage('Geçersiz karar', 'error', ''), 400);
	if (!(await getTokenStore(env).status()).linked) return notLinkedPage();

	let decidedDay: unknown[] = [];
	const result = await decideReview(orderId, decision, {
		kv: env.TOKENS,
		parasut: createParasutClient(env),
		// Yalnızca siparişin günü istenir: tarihsiz Shopier listesi son 60 günle sınırlı.
		listOrders: async (orderDate) => (decidedDay = (await shopier.listOrdersInRange({ since: orderDate, until: orderDate })).orders),
		contactDefaults: contactDefaultsFromEnv(env),
	});
	console.log('admin.contacts.review', { orderId, decision: decision.kind, ...(result.ok ? { outcome: result.outcome } : { error: result.error }) });

	let flash: Parameters<typeof renderContactReviewPage>[1];
	if (!result.ok) flash = { tone: 'error', title: 'Karar uygulanamadı', body: esc(result.error) };
	else if (result.outcome.action === 'linked' || result.outcome.action === 'created') {
		const verb = result.outcome.action === 'linked' ? 'mevcut müşteriye bağlandı' : 'için yeni müşteri oluşturuldu';
		const who = orderNames(decidedDay).get(orderId);
		flash = {
			tone: 'success',
			title: `${who ? `${who} (${orderId})` : orderId} ${verb}`,
			body: `contact ${parasutContactLink(env.PARASUT_COMPANY_ID, result.outcome.contactId)}. Faturası taslak fatura oluşturma sayfasından ya da yarın sabahki otomatik çalışmada açılır. <a class="${LINK}" href="/admin/invoices/create">Taslak fatura oluştur</a>`,
		};
	} else if (result.outcome.action === 'error') flash = { tone: 'error', title: 'Paraşüt hatası', body: esc(result.outcome.error) };
	else flash = { tone: 'success', title: `${orderId}: ${result.outcome.action}`, body: '' };
	const pending = await listPendingReviews(env.TOKENS);
	return html(renderContactReviewPage(pending, flash, await reviewNames(shopier, pending), env.PARASUT_COMPANY_ID));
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
	if (!(await isAuthorizedAdmin(req, env.ADMIN_PASSWORD))) return unauthorizedResponse(req);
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

	const allIds = [...new Set(await contactIdsFromOrderRecords(env.TOKENS))];
	// Önceden tam bulunanlar Paraşüt'e yeniden sorulmaz (?hepsi=1 ile hepsi). "only" seçiliyse o kayıt her zaman okunur.
	const known = await readCompleteContacts(env.TOKENS);
	const recheckAll = !apply && url.searchParams.get('hepsi') === '1';
	const contactIds = recheckAll ? allIds : allIds.filter((id) => !known.has(id) || id === only);
	const skippedKnown = allIds.length - contactIds.length;
	// Ad soyadlar ayrı haritada: outcomes loglanıyor, kişisel veri içermemeli.
	const names = new Map<string, string>();
	const started = Date.now();
	const parasut = countingParasut(createParasutClient(env));
	const outcomes = await fillMissingContactDefaults(contactIds, defaults, parasut, { apply, only }, names);
	const remembered = await rememberCompleteContacts(env.TOKENS, known, outcomes);
	console.log('admin.contact_defaults', { apply, only, recheckAll, skippedKnown, remembered, ms: Date.now() - started, parasutRequests: parasut.count(), outcomes });
	return html(renderContactDefaultsPage(outcomes, apply, defaults, names, skippedKnown, env.PARASUT_COMPANY_ID));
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
		listOrders: async (since) => (await shopier.listOrdersInRange({ since })).orders,
		kv: env.TOKENS,
		parasut: createParasutClient(env),
		vatRate,
		contactDefaults: contactDefaultsFromEnv(env),
	});
	console.log('sweep.done', summary);
}

/** wrangler.jsonc → triggers.crons ile aynı olmalı. Dışa aktarmayın: workerd ana modülde handler olmayan export kabul etmiyor. */
const CRON_KEEPALIVE = '0 3 * * 1';
const CRON_DAILY_SWEEP = '0 5 * * *';

export default {
	async fetch(req, env, ctx): Promise<Response> {
		const url = new URL(req.url);
		const path = url.pathname.replace(/\/+$/, '') || '/';

		if (path === '/admin/login' && (req.method === 'GET' || req.method === 'POST')) return adminLogin(req, url, env);
		if (path === '/admin/logout' && req.method === 'POST') return adminLogout(req, url);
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
		if (path === '/admin/invoices/mark' && req.method === 'POST') return adminMarkInvoice(req, url, env);
		if (path === '/admin/contacts/review' && (req.method === 'GET' || req.method === 'POST')) {
			return adminContactReview(req, url, env);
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
