import type { ContactOutcome, ContactReview, NameCandidate } from '../customers/sync';
import type { FillField, FillOutcome } from '../customers/fill-defaults';
import type { ContactDefaults } from '../customers/normalize';
import type { DraftOutcome, DraftResult } from '../invoices/create';
import type { InvoiceState, OrderInvoiceRow } from '../invoices/status';
import type { TokenStatus } from '../parasut/token-manager';
import type { BackfillResult } from './backfill';
import { MAX_ORDERS_PER_RUN } from './backfill';
import { alert, badge, BUTTON_OUTLINE, BUTTON_PRIMARY, card, esc, ICON, INPUT, LABEL, LINK, metric, table, tabs, type Tone } from './ui/components';
import { renderBarePage, renderLayout } from './ui/layout';
import type { NameMap } from './names';
import { ADMIN_USERNAME } from '../security';
import type { RangeView } from '../dates';
import { MAX_ORDER_PAGES, ORDER_PAGE_SIZE } from '../shopier/client';

const dateTime = (ms: number | null): string =>
	ms === null
		? '—'
		: new Intl.DateTimeFormat('tr-TR', { timeZone: 'Europe/Istanbul', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ms));

const modeBadge = (dryRun: boolean) => (dryRun ? badge('warning', 'Deneme modu') : badge('success', 'Gerçek çalıştırma'));

/* ---------------------------- Genel durum ---------------------------- */

/**
 * Kişi hücresi: ad soyad biliniyorsa önde, ID altında küçük gri. Ad yoksa
 * yalnızca ID. Ad soyad sayfa açılırken canlı gelir (bkz. admin/names.ts).
 */
function personCell(id: string, names: NameMap | undefined, wrapId: (idHtml: string) => string = (h) => h): string {
	const name = names?.get(id);
	return name ? `<span class="block font-medium text-gray-800 dark:text-white/90">${esc(name)}</span><span class="block text-xs text-gray-400">${wrapId(esc(id))}</span>` : wrapId(esc(id));
}

/**
 * Paraşüt arayüzündeki kayıt sayfası:
 * https://uygulama.parasut.com/<firma no>/satislar/<fatura ID> (satış faturası),
 * https://uygulama.parasut.com/<firma no>/musteriler/<contact ID> (müşteri kartı).
 * Firma no ya da kayıt ID rakam değilse null (link yerine düz metin gösterilir).
 */
export type ParasutPage = 'satislar' | 'musteriler';

export function parasutUrl(companyId: string | undefined, page: ParasutPage, id: string): string | null {
	const company = companyId?.trim() ?? '';
	if (!/^\d+$/.test(company) || !/^\d+$/.test(id)) return null;
	return `https://uygulama.parasut.com/${company}/${page}/${id}`;
}

export const parasutInvoiceUrl = (companyId: string | undefined, invoiceId: string) => parasutUrl(companyId, 'satislar', invoiceId);

/** labelHtml zaten kaçışlı HTML. Link yeni sekmede açılır; URL üretilemezse yalnızca etiket. */
function parasutLink(companyId: string | undefined, page: ParasutPage, id: string, labelHtml: string): string {
	const href = parasutUrl(companyId, page, id);
	return href ? `<a class="${LINK}" href="${esc(href)}" target="_blank" rel="noopener" title="Paraşüt'te aç">${labelHtml} ↗</a>` : labelHtml;
}

export const parasutInvoiceLink = (companyId: string | undefined, invoiceId: string, labelHtml: string): string => parasutLink(companyId, 'satislar', invoiceId, labelHtml);

/** Müşteri kartı linki; etiket verilmezse ID. */
export const parasutContactLink = (companyId: string | undefined, contactId: string, labelHtml: string = esc(contactId)): string =>
	parasutLink(companyId, 'musteriler', contactId, labelHtml);

/** Buton metinleri için: "Ad Soyad (ID)" ya da yalnızca ID. */
const personLabel = (id: string, names: NameMap | undefined): string => {
	const name = names?.get(id);
	return name ? `${esc(name)} (${esc(id)})` : esc(id);
};

/**
 * Tarih aralığı seçici: hazır aralıklar (son 7 gün, 2 hafta, 1 ay, 2 ay) ve
 * başka bir başlangıç tarihi. extra: korunacak diğer sorgu parametreleri.
 */
function rangeBar(path: string, range: RangeView, extra: Record<string, string> = {}): string {
	const href = (since: string) => esc(`${path}?${new URLSearchParams({ ...extra, since })}`);
	const hidden = Object.entries(extra)
		.map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
		.join('');
	return `<div class="flex flex-wrap items-end gap-4">
${tabs(range.presets.map((p) => ({ href: href(p.since), label: p.label, active: p.since === range.since })))}
<form method="GET" action="${path}" class="flex items-end gap-2">${hidden}<div><label class="${LABEL}" for="since">Başlangıç tarihi</label><input class="${INPUT}" type="date" id="since" name="since" value="${esc(range.since)}" required></div><button type="submit" class="${BUTTON_OUTLINE}">Uygula</button></form>
</div>`;
}

/** Shopier listesi sayfa sınırına takıldıysa uyarı (sıra en yeniden eskiye: eksik olanlar en eskiler). */
const truncatedNotice = (range: RangeView | undefined): string =>
	range?.truncated
		? alert(
				'warning',
				'Sipariş listesi eksik',
				`Bu aralıkta ${MAX_ORDER_PAGES * ORDER_PAGE_SIZE}'den fazla sipariş var; yalnızca en yeni ${MAX_ORDER_PAGES * ORDER_PAGE_SIZE} tanesi okundu. Daha yakın bir başlangıç tarihi seçin.`,
			)
		: '';

export function renderHomePage(status: TokenStatus, processedOrders: number): string {
	const connection = status.linked
		? badge('success', 'Bağlı')
		: status.reauthRequired
			? badge('error', 'Yeniden bağlanmalı')
			: badge('gray', 'Bağlı değil');

	const metrics = `<div class="grid grid-cols-1 gap-4 sm:grid-cols-2 md:gap-6 xl:grid-cols-3">
${metric('Paraşüt bağlantısı', status.linked ? 'Bağlı' : 'Bağlı değil', ICON.link, connection)}
${metric('İşlenen Shopier siparişi', String(processedOrders), ICON.box)}
${metric('Refresh token geçerliliği', dateTime(status.refreshExpiresAt), ICON.clock, status.lastTokenAt ? badge('gray', `Son: ${dateTime(status.lastTokenAt)}`) : '')}
</div>`;

	const notice = status.linked
		? ''
		: alert(
				status.reauthRequired ? 'error' : 'warning',
				status.reauthRequired ? 'Paraşüt bağlantısı düştü' : 'Paraşüt henüz bağlanmadı',
				`Müşteri aktarımı için Paraşüt hesabını bağlayın. <a class="${LINK}" href="/parasut/oauth/start">Paraşüt'ü bağla</a>`,
			);

	const actions = card(
		'İşlemler',
		`<div class="flex flex-wrap gap-3">
<a class="${BUTTON_PRIMARY}" href="/admin/invoices">Fatura durumu</a>
<a class="${BUTTON_OUTLINE}" href="/admin/backfill">Müşteri aktarımı</a>
<a class="${BUTTON_OUTLINE}" href="/admin/contacts/defaults">Eksik müşteri bilgileri</a>
<a class="${BUTTON_OUTLINE}" href="/parasut/oauth/start">${status.linked ? "Paraşüt'ü yeniden bağla" : "Paraşüt'ü bağla"}</a>
</div>`,
		'Her işlem önce deneme modunda açılır; Paraşüt’e yalnızca onay butonuyla yazılır.',
	);

	return renderLayout({ title: 'Genel durum', active: 'home', body: `${notice}${metrics}${actions}` });
}

/* ---------------------------- Mesaj sayfası ---------------------------- */

export function renderMessagePage(title: string, tone: 'success' | 'warning' | 'error' | 'info', bodyHtml: string): string {
	return renderLayout({ title, active: 'home', body: alert(tone, title, bodyHtml) });
}

/* ---------------------------- Müşteri aktarımı ---------------------------- */

const ACTION: Record<ContactOutcome['action'], { label: string; tone: Tone }> = {
	already_done: { label: 'Daha önce işlendi', tone: 'gray' },
	skipped: { label: 'Atlandı', tone: 'warning' },
	linked: { label: 'Mevcut müşteriye bağlandı', tone: 'brand' },
	created: { label: 'Yeni müşteri oluşturuldu', tone: 'success' },
	would_link: { label: 'Mevcut müşteri kullanılacak', tone: 'brand' },
	would_create: { label: 'Yeni müşteri oluşturulacak', tone: 'success' },
	needs_review: { label: 'Müşteri onayı bekliyor', tone: 'warning' },
	would_review: { label: 'Müşteri onayı istenecek', tone: 'warning' },
	error: { label: 'HATA', tone: 'error' },
};

const SKIP_REASON: Record<string, string> = {
	not_paid: 'Ödenmemiş sipariş',
	no_customer_key: 'E-posta ve geçerli telefon yok',
	no_name: 'Ad soyad yok',
	marked_invoiced: 'Faturası elle işaretlenmiş',
};

const VIA: Record<string, string> = { kv: 'eşleme kaydı', search: "Paraşüt'te e-posta ile bulundu", run: 'aynı çalıştırmada', review: 'panelde seçildi' };

function outcomeDetail(o: ContactOutcome, companyId: string | undefined): string {
	const contact = (id: string) => parasutContactLink(companyId, id);
	switch (o.action) {
		case 'already_done':
		case 'created':
			return `contact ${contact(o.contactId)}`;
		case 'linked':
		case 'would_link':
			return `contact ${contact(o.contactId)} · ${esc(VIA[o.via] ?? o.via)}`;
		case 'skipped':
			return esc(SKIP_REASON[o.reason] ?? o.reason);
		case 'needs_review':
			return `Ad soyadı tutan ${o.candidates.length} müşteri var (contact ${o.candidates.map(contact).join(', ')}) · <a class="${LINK}" href="/admin/contacts/review">Karar ver</a>`;
		case 'would_review':
			// Deneme modu review:<id> yazmaz; karar sayfasında ancak uygulandıktan sonra görünür.
			return `Ad soyadı tutan ${o.candidates.length} müşteri var (contact ${o.candidates.map(contact).join(', ')}) · uygulayınca beklemeye alınır, karar <b>Müşteri onayı</b> sayfasından verilir`;
		case 'error':
			return `<span class="text-red-600 dark:text-red-500">${esc(o.error)}</span>`;
		default:
			return '';
	}
}

function backfillForm(since: string, limit: number, range?: RangeView): string {
	const presets = range
		? `<div class="mb-4 flex flex-wrap items-center gap-3"><span class="text-sm text-gray-500 dark:text-gray-400">Hızlı deneme:</span>${tabs(
				range.presets.map((p) => ({ href: esc(`/admin/backfill?${new URLSearchParams({ since: p.since, limit: String(limit) })}`), label: p.label, active: p.since === since })),
			)}</div>`
		: '';
	return `${presets}<form method="GET" action="/admin/backfill" class="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
<div><label class="${LABEL}" for="since">Başlangıç tarihi</label><input class="${INPUT}" type="date" id="since" name="since" value="${esc(since)}" required></div>
<div><label class="${LABEL}" for="limit">Bir çalıştırmada en fazla</label><input class="${INPUT}" type="number" id="limit" name="limit" min="1" max="${MAX_ORDERS_PER_RUN}" value="${limit}"></div>
<button type="submit" class="${BUTTON_OUTLINE}">Deneme çalıştır</button>
</form>`;
}

export function renderBackfillFormPage(defaultSince: string, range?: RangeView): string {
	return renderLayout({
		title: 'Müşteri aktarımı',
		active: 'backfill',
		body: card(
			'Shopier siparişlerinden Paraşüt müşterisi',
			backfillForm(defaultSince, MAX_ORDERS_PER_RUN, range),
			"Seçilen tarihten itibaren ödenmiş siparişlerin müşterileri Paraşüt'te bulunur ya da oluşturulur. Deneme Paraşüt'e hiçbir şey yazmaz.",
		),
	});
}

export function renderBackfillPage(result: BackfillResult, names?: NameMap, parasutCompanyId?: string, range?: RangeView): string {
	const { params } = result;
	const counts = new Map<ContactOutcome['action'], number>();
	for (const o of result.outcomes) counts.set(o.action, (counts.get(o.action) ?? 0) + 1);
	const summary = [...counts].map(([a, n]) => badge(ACTION[a].tone, `${ACTION[a].label}: ${n}`)).join(' ');

	const hasErrors = result.outcomes.some((o) => o.action === 'error');
	const canApply = params.dryRun && !hasErrors && result.outcomes.some((o) => o.action === 'would_create' || o.action === 'would_link' || o.action === 'would_review');

	const notice = params.dryRun
		? alert('warning', "DENEME — Paraşüt'e hiçbir şey yazılmadı", 'Tabloyu kontrol edin. Doğruysa aşağıdaki butonla gerçek çalıştırmayı başlatın.')
		: alert('success', 'Gerçek çalıştırma tamamlandı', "Sonuçlar Paraşüt'e yazıldı. Tekrar çalıştırmak işlenmiş siparişleri atlar.");

	const stats = `<div class="flex flex-wrap items-center gap-2 text-sm text-gray-500 dark:text-gray-400">
<span>Başlangıç <b class="text-gray-800 dark:text-white/90">${esc(params.since)}</b></span><span aria-hidden="true">·</span>
<span>Eşleşen sipariş <b class="text-gray-800 dark:text-white/90">${result.matched}</b></span><span aria-hidden="true">·</span>
<span>Sınır ${params.limit}</span>
${result.remaining ? `<span aria-hidden="true">·</span>${badge('warning', `Sırada bekleyen: ${result.remaining}`)}` : ''}
</div>
<div class="flex flex-wrap gap-2">${summary || badge('gray', 'İşlenecek sipariş yok')}</div>`;

	const rows = result.outcomes.map((o) => ({
		cells: [personCell(o.orderId, names), esc(o.date), badge(ACTION[o.action].tone, ACTION[o.action].label), outcomeDetail(o, parasutCompanyId)],
	}));

	const applyForm = canApply
		? `<form method="POST" action="/admin/backfill" class="flex flex-wrap items-center gap-3"><input type="hidden" name="since" value="${esc(params.since)}"><input type="hidden" name="limit" value="${params.limit}"><button type="submit" class="${BUTTON_PRIMARY}">Paraşüt'e yaz (gerçek çalıştırma)</button><span class="text-sm text-gray-500 dark:text-gray-400">Yalnızca bu tablodaki siparişler işlenir.</span></form>`
		: hasErrors && params.dryRun
			? alert('error', 'Hata varken gerçek çalıştırma kapalı', 'Hatalı satırları giderip denemeyi tekrar çalıştırın.')
			: '';

	return renderLayout({
		title: 'Müşteri aktarımı',
		active: 'backfill',
		headerExtra: modeBadge(params.dryRun),
		body: [
			notice,
			truncatedNotice(range),
			card('Sonuç', `${stats}${table(['Müşteri / sipariş', 'Tarih', 'Sonuç', 'Ayrıntı'], rows, 'Bu tarihten itibaren sipariş yok.')}${applyForm}`),
			card('Yeni deneme', backfillForm(params.since, params.limit, range)),
		].join(''),
	});
}

/* ---------------------------- Fatura durumu ---------------------------- */

export type InvoiceFilter = 'faturasiz' | 'resmilesmemis' | 'hepsi';

export const parseInvoiceFilter = (v: string | null): InvoiceFilter =>
	v === 'resmilesmemis' || v === 'hepsi' ? v : 'faturasiz';

const INVOICE_STATE: Record<InvoiceState, { label: string; tone: Tone; filter: Exclude<InvoiceFilter, 'hepsi'> | null }> = {
	no_invoice: { label: 'Faturası yok', tone: 'error', filter: 'faturasiz' },
	ambiguous: { label: 'Kontrol et', tone: 'warning', filter: 'faturasiz' },
	no_contact: { label: 'Müşteri aktarılmamış', tone: 'gray', filter: 'faturasiz' },
	contact_review: { label: 'Müşteri onayı bekliyor', tone: 'warning', filter: 'faturasiz' },
	error: { label: 'HATA', tone: 'error', filter: 'faturasiz' },
	invoiced_draft: { label: 'Fatura var, resmileşmedi', tone: 'info', filter: 'resmilesmemis' },
	invoiced_formalized: { label: 'Resmileşti', tone: 'success', filter: null },
	marked: { label: 'Elle işaretlendi', tone: 'brand', filter: null },
};

const E_DOC: Record<string, string> = { e_archives: 'e-Arşiv', e_invoices: 'e-Fatura', e_smms: 'e-SMM' };

const money = (s: string): string => {
	const n = Number(s);
	return Number.isFinite(n) ? new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY' }).format(n) : esc(s);
};

function invoiceDetail(r: OrderInvoiceRow, companyId: string | undefined): string {
	if (r.state === 'error') return `<span class="text-red-600 dark:text-red-500">${esc(r.error ?? '')}</span>`;
	if (r.state === 'ambiguous') return `${r.candidates} olası fatura (aynı müşteri, aynı tutar)`;
	if (r.state === 'no_contact') return `<a class="${LINK}" href="/admin/backfill?since=${esc(r.date)}">Müşteriyi aktar</a>`;
	if (r.state === 'contact_review') return `<a class="${LINK}" href="/admin/contacts/review">Müşteri kararı ver</a>`;
	if (!r.invoice) return '';
	const ref = parasutInvoiceLink(companyId, r.invoice.id, `${r.invoice.invoiceNo ? `${esc(r.invoice.invoiceNo)} · ` : ''}#${esc(r.invoice.id)}`);
	if (r.invoice.matchedBy === 'manual') return `${ref} <span class="text-gray-400">(elle işaretlendi)</span>`;
	const by = r.invoice.matchedBy === 'order_no' ? 'Sipariş No ile' : 'tutar ile';
	const edoc = r.invoice.eDocumentType ? ` · ${esc(E_DOC[r.invoice.eDocumentType] ?? r.invoice.eDocumentType)}` : '';
	return `${ref} <span class="text-gray-400">(${by}${edoc})</span>`;
}

const MARKABLE: ReadonlySet<InvoiceState> = new Set(['no_invoice', 'ambiguous', 'no_contact', 'contact_review']);

/** Fatura durumu tablosundaki "İşlem" sütunu: faturalı işaretle / işareti kaldır. */
function markCell(r: OrderInvoiceRow): string {
	// Sipariş tarihi: sunucu Shopier'den yalnızca o günü ister (tarihsiz liste son 60 günle sınırlı).
	const order = `<input type="hidden" name="order" value="${esc(r.orderId)}"><input type="hidden" name="date" value="${esc(r.date)}">`;
	if (r.state === 'marked') {
		return `<form method="POST" action="/admin/invoices/mark">${order}<input type="hidden" name="unmark" value="1"><button type="submit" class="${BUTTON_OUTLINE}">İşareti kaldır</button></form>`;
	}
	if (!MARKABLE.has(r.state)) return '';
	return `<form method="POST" action="/admin/invoices/mark" class="flex items-center gap-2">${order}<input class="${INPUT} max-w-36" name="invoice" inputmode="numeric" pattern="[0-9]+" required placeholder="Fatura ID" aria-label="${esc(r.orderId)} için Paraşüt fatura ID"><button type="submit" class="${BUTTON_OUTLINE} shrink-0">Faturalı işaretle</button></form>`;
}

export function renderInvoicesPage(
	rows: OrderInvoiceRow[],
	filter: InvoiceFilter,
	since: string | undefined,
	names?: NameMap,
	parasutCompanyId?: string,
	range?: RangeView,
): string {
	const count = (f: InvoiceFilter) => (f === 'hepsi' ? rows.length : rows.filter((r) => INVOICE_STATE[r.state].filter === f).length);
	const visible = filter === 'hepsi' ? rows : rows.filter((r) => INVOICE_STATE[r.state].filter === filter);
	const qs = (f: InvoiceFilter) => `/admin/invoices?durum=${f}${since ? `&since=${esc(since)}` : ''}`;

	const n = (s: InvoiceState) => rows.filter((r) => r.state === s).length;
	const metrics = `<div class="grid grid-cols-1 gap-4 sm:grid-cols-2 md:gap-6 xl:grid-cols-4">
${metric('Faturası yok', String(n('no_invoice')), ICON.alertCircle, n('ambiguous') ? badge('warning', `+${n('ambiguous')} kontrol et`) : '')}
${metric('Fatura var, resmileşmedi', String(n('invoiced_draft')), ICON.receipt)}
${metric('Resmileşti', String(n('invoiced_formalized')), ICON.check)}
${metric('Müşteri aktarılmamış', String(n('no_contact')), ICON.users)}
</div>`;

	const filterBar = `<div class="flex flex-wrap items-end justify-between gap-4">
${tabs([
	{ href: qs('faturasiz'), label: 'Faturası olmayanlar', active: filter === 'faturasiz', count: count('faturasiz') },
	{ href: qs('resmilesmemis'), label: 'Resmileşmemiş', active: filter === 'resmilesmemis', count: count('resmilesmemis') },
	{ href: qs('hepsi'), label: 'Hepsi', active: filter === 'hepsi', count: count('hepsi') },
])}
</div>`;
	const rangeRow = range ? rangeBar('/admin/invoices', range, { durum: filter }) : '';

	const tableRows = visible.map((r) => ({
		cells: [personCell(r.orderId, names), esc(r.date), money(r.total), badge(INVOICE_STATE[r.state].tone, INVOICE_STATE[r.state].label), invoiceDetail(r, parasutCompanyId), r.contactId ? parasutContactLink(parasutCompanyId, r.contactId) : '—', markCell(r)],
	}));
	const emptyText = filter === 'faturasiz' ? 'Faturası olmayan sipariş yok.' : filter === 'resmilesmemis' ? 'Resmileşmemiş fatura yok.' : 'Sipariş yok.';

	const explain = `${since ? `<b>${esc(since)}</b> ve sonrasındaki ödenmiş Shopier siparişleri. ` : ''}Eşleştirme: önce faturanın <b>Sipariş No</b> alanı Shopier sipariş ID'sine bakılır; yoksa aynı müşteride, sipariş tarihinde ya da sonrasında düzenlenmiş ve <b>genel toplamı sipariş toplamına eşit</b> fatura aranır. Birden fazla aday varsa "Kontrol et" gösterilir. Paraşüt'e yalnızca okuma isteği atılır.<br>Faturası kesilmiş ama burada görünmeyen sipariş için <b>Faturalı işaretle</b>: Paraşüt'teki fatura ID'sini girin (faturanın Paraşüt adresindeki numara). Fatura var olmalı, satış faturası olmalı ve genel toplamı sipariş toplamına eşit olmalı; işaretli sipariş "Elle işaretlendi" sayılır, taslak fatura oluşturma ve günlük cron onu atlar.`;

	const createCta =
		n('no_invoice') > 0
			? `<div class="flex flex-wrap items-center gap-3"><a class="${BUTTON_PRIMARY}" href="/admin/invoices/create${since ? `?since=${esc(since)}` : ''}">Faturası olmayanlar için taslak fatura oluştur</a><span class="text-sm text-gray-500 dark:text-gray-400">Önce önizleme açılır; Paraşüt'e yalnızca onayla yazılır. Resmileştirme yapılmaz.</span></div>`
			: '';

	return renderLayout({
		title: 'Fatura durumu',
		active: 'invoices',
		body: [rangeRow, truncatedNotice(range), metrics, createCta, card('Ödenmiş Shopier siparişleri', `${filterBar}${table(['Müşteri / sipariş', 'Tarih', 'Tutar', 'Durum', 'Paraşüt faturası', 'Paraşüt contact', 'İşlem'], tableRows, emptyText)}`, explain)].join(''),
	});
}

/* ---------------------------- Taslak fatura oluşturma ---------------------------- */

const DRAFT: Record<DraftOutcome['action'], { label: string; tone: Tone }> = {
	will_create: { label: 'Taslak oluşturulacak', tone: 'success' },
	created: { label: 'Taslak oluşturuldu', tone: 'success' },
	already_exists: { label: 'Zaten var', tone: 'gray' },
	skipped: { label: 'Atlandı', tone: 'warning' },
	not_selected: { label: 'Bu turda seçilmedi', tone: 'gray' },
	error: { label: 'HATA', tone: 'error' },
};

const SKIP_LABEL: Record<string, string> = {
	has_discount: 'İndirimli sipariş: elle kesin',
	unsupported_currency: 'TL dışı para birimi',
	amounts_inconsistent: 'Tutarlar tutarsız',
	no_lines: 'Ürün satırı yok',
	needs_review: 'Kontrol et',
	no_contact: 'Müşteri aktarılmamış',
	contact_review: 'Müşteri onayı bekliyor',
};

const num = (n: number, digits = 2) => new Intl.NumberFormat('tr-TR', { minimumFractionDigits: digits, maximumFractionDigits: 6 }).format(n);

function draftDetail(o: DraftOutcome, companyId: string | undefined): string {
	switch (o.action) {
		case 'will_create':
			return `<ul class="space-y-1">${o.lines
				.map(
					(l) =>
						`<li>${esc(l.description)} · ${l.quantity} × ${money(l.grossUnit)} <span class="text-gray-400">(KDV hariç ${num(l.netUnit)} ₺, %${num(l.vatRate, 0)} KDV)</span><br><span class="text-xs ${l.product.status === 'found' ? 'text-gray-400' : 'text-amber-600 dark:text-orange-400'}">${
							l.product.status === 'found'
								? `Paraşüt ürünü #${esc(l.product.id)} (${esc(l.productCode)})`
								: `Paraşüt'te ürün oluşturulacak: ${esc(l.productCode)}`
						}</span></li>`,
				)
				.join('')}</ul>`;
		case 'created':
			return `${parasutInvoiceLink(companyId, o.invoiceId, `Paraşüt fatura #${esc(o.invoiceId)}`)}${o.productsCreated.length ? ` · ${o.productsCreated.length} yeni Paraşüt ürünü (${o.productsCreated.map(esc).join(', ')})` : ''}${
				o.totalMatches === false
					? ` · <span class="text-amber-600 dark:text-orange-400">Paraşüt toplamı ${money(o.parasutTotal ?? '')}: sipariş toplamından farklı, kontrol edin</span>`
					: o.totalMatches === true
						? ' · toplam tutuyor'
						: ''
			}`;
		case 'already_exists':
			return parasutInvoiceLink(companyId, o.invoiceId, `Paraşüt fatura #${esc(o.invoiceId)}`);
		case 'skipped':
			return `${esc(SKIP_LABEL[o.reason] ?? o.reason)}${o.detail && o.reason !== 'has_discount' ? ` · ${esc(o.detail)}` : ''}`;
		case 'error':
			return `<span class="text-red-600 dark:text-red-500">${esc(o.error)}</span>`;
		default:
			return '';
	}
}

export function renderDraftInvoicesPage(
	result: DraftResult,
	apply: boolean,
	vatRate: number,
	names?: NameMap,
	parasutCompanyId?: string,
	range?: RangeView,
): string {
	const sinceField = range ? `<input type="hidden" name="since" value="${esc(range.since)}">` : '';
	const { outcomes } = result;
	const pending = outcomes.filter((o) => o.action === 'will_create' || o.action === 'not_selected');
	const created = outcomes.filter((o) => o.action === 'created');
	const mismatched = created.filter((o) => o.action === 'created' && o.totalMatches === false).length;
	const hasErrors = outcomes.some((o) => o.action === 'error');
	const first = pending[0]?.orderId;

	const notice = apply
		? alert(
				mismatched ? 'warning' : 'success',
				`${created.length} taslak fatura oluşturuldu`,
				`Paraşüt'te kontrol edin: müşteri, satırlar, KDV ve toplam. Faturalar taslak; resmileştirme sizde.${mismatched ? ` <b>${mismatched} faturada Paraşüt toplamı sipariş toplamından farklı.</b>` : ''}`,
			)
		: alert(
				'warning',
				"DENEME — Paraşüt'e hiçbir şey yazılmadı",
				`Önce tek bir sipariş için oluşturup Paraşüt'te kontrol edin (ürün eşlemesi ve KDV yuvarlaması bu faturayla teyit edilecek). Eksik Paraşüt ürünleri yalnızca oluşturma sırasında açılır.`,
			);

	const rows = outcomes.map((o) => ({ cells: [personCell(o.orderId, names), esc(o.date), money(o.total), badge(DRAFT[o.action].tone, DRAFT[o.action].label), draftDetail(o, parasutCompanyId)] }));

	const forms =
		pending.length && !hasErrors && first
			? `<div class="flex flex-wrap gap-3">
<form method="POST" action="/admin/invoices/create">${sinceField}<input type="hidden" name="only" value="${esc(first)}"><button type="submit" class="${BUTTON_OUTLINE}">Önce yalnızca ${personLabel(first, names)} için oluştur</button></form>
<form method="POST" action="/admin/invoices/create">${sinceField}<button type="submit" class="${BUTTON_PRIMARY}">Kalan ${pending.length} sipariş için taslak oluştur</button></form>
</div>`
			: hasErrors
				? alert('error', 'Hata varken oluşturma kapalı', 'Hatalı satırları giderip sayfayı yenileyin.')
				: '';

	const info = `${range ? `<b>${esc(range.since)}</b> ve sonrasındaki f` : 'F'}aturası olmayan ödenmiş siparişler. Satırlar KDV dahil Shopier fiyatından <b>%${num(vatRate, 0)}</b> KDV ile net fiyata çevrilir; kargo ayrı satır. Her satır, kodu <b>SHOPIER-&lt;ürün ID&gt;</b> olan Paraşüt ürününe bağlanır; yoksa Shopier ürün adıyla oluşturulur. Düzenleme tarihi ve Sipariş No siparişten gelir. Zaten faturası olan <b>${result.alreadyInvoiced}</b> sipariş listede yok.${result.remaining ? ` Sırada bekleyen: <b>${result.remaining}</b> (tekrar çalıştırın).` : ''}`;

	return renderLayout({
		title: 'Taslak fatura oluşturma',
		active: 'invoices',
		headerExtra: modeBadge(!apply),
		body: [
			!apply && range ? rangeBar('/admin/invoices/create', range) : '',
			truncatedNotice(range),
			notice,
			card('Siparişler', `${table(['Müşteri / sipariş', 'Tarih', 'Tutar', 'Sonuç', 'Ayrıntı'], rows, 'Faturası olmayan sipariş yok.')}${forms}`, info),
			`<p class="text-sm"><a class="${LINK}" href="/admin/invoices${range ? `?since=${esc(range.since)}` : ''}">← Fatura durumuna dön</a></p>`,
		].join(''),
	});
}

/* ---------------------------- Eksik müşteri bilgileri ---------------------------- */

const FILL: Record<FillOutcome['action'], { label: string; tone: Tone }> = {
	will_update: { label: 'Tamamlanacak', tone: 'success' },
	updated: { label: 'Tamamlandı', tone: 'success' },
	skip_complete: { label: 'Eksik yok', tone: 'gray' },
	skip_has_relationships: { label: 'Atlandı: elle güncelleyin', tone: 'warning' },
	not_selected: { label: 'Bu turda seçilmedi', tone: 'gray' },
	error: { label: 'HATA', tone: 'error' },
};

const FIELD_LABEL: Record<FillField, string> = { tax_number: 'TCKN/VKN', city: 'İl', district: 'İlçe' };

export function renderContactDefaultsPage(
	outcomes: FillOutcome[],
	apply: boolean,
	defaults: ContactDefaults,
	names?: NameMap,
	/** Önceden tam bulunduğu için bu açılışta Paraşüt'e sorulmayan müşteri sayısı. */
	knownComplete = 0,
	parasutCompanyId?: string,
): string {
	const rows = outcomes.map((o) => {
		const fields = 'fields' in o ? o.fields.map((f) => FIELD_LABEL[f]).join(', ') : '';
		const detail =
			o.action === 'error'
				? `<span class="text-red-600 dark:text-red-500">${esc(o.error)}</span>`
				: o.action === 'skip_has_relationships'
					? `${esc(o.detail)} · eksik: ${esc(fields)}`
					: esc(fields);
		return { cells: [personCell(o.contactId, names, (h) => parasutContactLink(parasutCompanyId, o.contactId, h)), badge(FILL[o.action].tone, FILL[o.action].label), detail] };
	});
	const pending = outcomes.filter((o) => o.action === 'will_update' || o.action === 'not_selected');
	const hasErrors = outcomes.some((o) => o.action === 'error');
	const first = pending[0]?.contactId;
	const updated = outcomes.filter((o) => o.action === 'updated').length;

	const notice = apply
		? alert('success', `${updated} müşteri güncellendi`, "Paraşüt'te kontrol edin: eksik alanlar dolmuş, diğer alanlar yerinde olmalı.")
		: alert('warning', "DENEME — Paraşüt'e hiçbir şey yazılmadı", 'Önce tek bir müşteriyi güncelleyip Paraşüt’te kontrol etmeniz önerilir.');

	const forms =
		pending.length && !hasErrors && first
			? `<div class="flex flex-wrap gap-3">
<form method="POST" action="/admin/contacts/defaults"><input type="hidden" name="only" value="${esc(first)}"><button type="submit" class="${BUTTON_OUTLINE}">Önce yalnızca şu müşteriyi güncelle: ${personLabel(first, names)}</button></form>
<form method="POST" action="/admin/contacts/defaults"><button type="submit" class="${BUTTON_PRIMARY}">Kalan ${pending.length} müşterinin hepsini güncelle</button></form>
</div>`
			: hasErrors
				? alert('error', 'Hata varken güncelleme kapalı')
				: '';

	const knownCompleteNote = knownComplete
		? `<p class="mb-4 text-sm text-gray-500 dark:text-gray-400">${knownComplete} müşterinin bilgileri daha önce tam bulundu; sayfa hızlı açılsın diye Paraşüt'e yeniden sorulmadı. <a class="${LINK}" href="/admin/contacts/defaults?hepsi=1">Tümünü yeniden kontrol et</a></p>`
		: '';
	const rules = `Yalnızca <b>boş</b> alanlar doldurulur: TCKN/VKN boşsa <b>${esc(defaults.taxNumber ?? '—')}</b>; il ve ilçe <b>ikisi de</b> boşsa <b>${esc(defaults.city ?? '—')} / ${esc(defaults.district ?? '—')}</b>. Dolu alanlara ve kategori ya da yetkili kişi bağlı kayıtlara dokunulmaz.`;

	return renderLayout({
		title: 'Eksik müşteri bilgileri',
		active: 'contact-defaults',
		headerExtra: modeBadge(!apply),
		body: [
			notice,
			card(
				'Siparişlere bağlı müşteriler',
				`${knownCompleteNote}${table(['Müşteri / Paraşüt contact', 'Sonuç', 'Alanlar'], rows, knownComplete ? 'Kontrol edilecek yeni müşteri yok.' : 'Henüz işlenmiş sipariş yok.')}${forms}`,
				rules,
			),
		].join(''),
	});
}

/* ---------------------------- Müşteri onayı ---------------------------- */

const EMAIL_SIGNAL: Record<NameCandidate['email'], string> = { empty: 'e-postası boş', different: 'e-postası farklı' };
const PHONE_SIGNAL: Record<NameCandidate['phone'], string> = {
	same: 'telefonu aynı',
	different: 'telefonu farklı',
	empty: 'telefonu boş',
	unknown: 'siparişte telefon yok',
};

function candidateCell(r: ContactReview, companyId: string | undefined): string {
	const order = `<input type="hidden" name="order" value="${esc(r.orderId)}">`;
	const items = r.candidates
		.map(
			(c) => `<li class="flex flex-wrap items-center gap-3 py-1.5"><span>contact <b>${parasutContactLink(companyId, c.contactId)}</b> <span class="text-gray-400">· ${esc(EMAIL_SIGNAL[c.email])} · ${esc(PHONE_SIGNAL[c.phone])}</span></span><form method="POST" action="/admin/contacts/review">${order}<input type="hidden" name="decision" value="link"><input type="hidden" name="contact" value="${esc(c.contactId)}"><button type="submit" class="${BUTTON_OUTLINE}">Bu müşteriye bağla</button></form></li>`,
		)
		.join('');
	return `<ul>${items}</ul>`;
}

export function renderContactReviewPage(
	reviews: ContactReview[],
	flash?: { tone: 'success' | 'error'; title: string; body: string },
	names?: NameMap,
	parasutCompanyId?: string,
): string {
	const rows = reviews.map((r) => ({
		cells: [
			personCell(r.orderId, names),
			esc(r.orderDate),
			money(r.total),
			candidateCell(r, parasutCompanyId),
			`<form method="POST" action="/admin/contacts/review"><input type="hidden" name="order" value="${esc(r.orderId)}"><input type="hidden" name="decision" value="create"><button type="submit" class="${BUTTON_PRIMARY}">Yeni müşteri oluştur</button></form>`,
		],
	}));
	const explain = `Bu siparişlerin e-postası Paraşüt'te yok ama <b>ad soyadı tam tutan</b> müşteri var. Mükerrer kayıt ya da adaşı yanlış kişiye bağlamamak için müşteri oluşturulmadı; bu siparişlere karar verilene kadar fatura da açılmaz (günlük cron dahil). Contact ID'lerine tıklayıp müşteri kartını Paraşüt'te açarak kontrol edin. <b>Bu müşteriye bağla</b> derseniz bu e-postanın sonraki siparişleri de o müşteriye gider; mevcut müşteri kartındaki alanlara dokunulmaz.`;
	return renderLayout({
		title: 'Müşteri onayı',
		active: 'contact-review',
		body: [flash ? alert(flash.tone, flash.title, flash.body) : '', card('Karar bekleyen siparişler', table(['Müşteri / sipariş', 'Tarih', 'Tutar', 'Aynı ad soyadlı Paraşüt müşterileri', ''], rows, 'Karar bekleyen sipariş yok. Müşteri aktarımının deneme sonucunda "Müşteri onayı istenecek" görünen siparişler, aktarım uygulandıktan (ya da günlük cron çalıştıktan) sonra burada listelenir.'), explain)].join(''),
	});
}

export interface LoginPageOptions {
	/** safeNext ile süzülmüş dönüş adresi. */
	next: string;
	error?: 'wrong_password' | 'not_configured';
	loggedOut?: boolean;
}

/** /admin/login: TailAdmin sign-in kartı. Kullanıcı adı sabit; şifre yöneticileri için gizli alanda. */
export function renderLoginPage({ next, error, loggedOut }: LoginPageOptions): string {
	const notice =
		error === 'wrong_password'
			? alert('error', 'Şifre hatalı', 'Tekrar deneyin.')
			: error === 'not_configured'
				? alert('error', 'Giriş kapalı', 'ADMIN_PASSWORD secret’ı tanımlı değil: <code>wrangler secret put ADMIN_PASSWORD</code>')
				: loggedOut
					? alert('success', 'Çıkış yapıldı')
					: '';
	return renderBarePage(
		'Giriş',
		`<div class="rounded-2xl border border-gray-200 bg-white p-6 sm:p-8 dark:border-gray-800 dark:bg-white/[0.03]">
<h1 class="mb-2 text-xl font-semibold text-gray-800 dark:text-white/90">Panele giriş</h1>
<p class="mb-6 text-sm text-gray-500 dark:text-gray-400">Yönetici şifresini girin.</p>
${notice ? `<div class="mb-5">${notice}</div>` : ''}
<form method="POST" action="/admin/login" class="space-y-5">
<input type="hidden" name="next" value="${esc(next)}">
<input type="text" name="username" value="${esc(ADMIN_USERNAME)}" autocomplete="username" class="hidden" tabindex="-1" aria-hidden="true" readonly>
<div><label class="${LABEL}" for="password">Şifre</label><input class="${INPUT}" type="password" id="password" name="password" autocomplete="current-password" required autofocus></div>
<button type="submit" class="${BUTTON_PRIMARY} w-full">Giriş yap</button>
</form>
</div>`,
	);
}
