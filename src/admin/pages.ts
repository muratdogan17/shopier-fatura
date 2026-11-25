import type { ContactOutcome } from '../customers/sync';
import type { FillField, FillOutcome } from '../customers/fill-defaults';
import type { ContactDefaults } from '../customers/normalize';
import type { DraftOutcome, DraftResult } from '../invoices/create';
import type { InvoiceState, OrderInvoiceRow } from '../invoices/status';
import type { TokenStatus } from '../parasut/token-manager';
import type { BackfillResult } from './backfill';
import { MAX_ORDERS_PER_RUN } from './backfill';
import { alert, badge, BUTTON_OUTLINE, BUTTON_PRIMARY, card, esc, ICON, INPUT, LABEL, LINK, metric, table, tabs, type Tone } from './ui/components';
import { renderLayout } from './ui/layout';

const dateTime = (ms: number | null): string =>
	ms === null
		? '—'
		: new Intl.DateTimeFormat('tr-TR', { timeZone: 'Europe/Istanbul', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ms));

const modeBadge = (dryRun: boolean) => (dryRun ? badge('warning', 'Deneme modu') : badge('success', 'Gerçek çalıştırma'));

/* ---------------------------- Genel durum ---------------------------- */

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
	error: { label: 'HATA', tone: 'error' },
};

const SKIP_REASON: Record<string, string> = {
	not_paid: 'Ödenmemiş sipariş',
	no_customer_key: 'E-posta ve geçerli telefon yok',
	no_name: 'Ad soyad yok',
};

const VIA: Record<string, string> = { kv: 'eşleme kaydı', search: "Paraşüt'te e-posta ile bulundu", run: 'aynı çalıştırmada' };

function outcomeDetail(o: ContactOutcome): string {
	switch (o.action) {
		case 'already_done':
		case 'created':
			return `contact ${esc(o.contactId)}`;
		case 'linked':
		case 'would_link':
			return `contact ${esc(o.contactId)} · ${esc(VIA[o.via] ?? o.via)}`;
		case 'skipped':
			return esc(SKIP_REASON[o.reason] ?? o.reason);
		case 'error':
			return `<span class="text-red-600 dark:text-red-500">${esc(o.error)}</span>`;
		default:
			return '';
	}
}

function backfillForm(since: string, limit: number): string {
	return `<form method="GET" action="/admin/backfill" class="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
<div><label class="${LABEL}" for="since">Başlangıç tarihi</label><input class="${INPUT}" type="date" id="since" name="since" value="${esc(since)}" required></div>
<div><label class="${LABEL}" for="limit">Bir çalıştırmada en fazla</label><input class="${INPUT}" type="number" id="limit" name="limit" min="1" max="${MAX_ORDERS_PER_RUN}" value="${limit}"></div>
<button type="submit" class="${BUTTON_OUTLINE}">Deneme çalıştır</button>
</form>`;
}

export function renderBackfillFormPage(defaultSince: string): string {
	return renderLayout({
		title: 'Müşteri aktarımı',
		active: 'backfill',
		body: card(
			'Shopier siparişlerinden Paraşüt müşterisi',
			backfillForm(defaultSince, MAX_ORDERS_PER_RUN),
			"Seçilen tarihten itibaren ödenmiş siparişlerin müşterileri Paraşüt'te bulunur ya da oluşturulur. Deneme Paraşüt'e hiçbir şey yazmaz.",
		),
	});
}

export function renderBackfillPage(result: BackfillResult): string {
	const { params } = result;
	const counts = new Map<ContactOutcome['action'], number>();
	for (const o of result.outcomes) counts.set(o.action, (counts.get(o.action) ?? 0) + 1);
	const summary = [...counts].map(([a, n]) => badge(ACTION[a].tone, `${ACTION[a].label}: ${n}`)).join(' ');

	const hasErrors = result.outcomes.some((o) => o.action === 'error');
	const canApply = params.dryRun && !hasErrors && result.outcomes.some((o) => o.action === 'would_create' || o.action === 'would_link');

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
		cells: [esc(o.orderId), esc(o.date), badge(ACTION[o.action].tone, ACTION[o.action].label), outcomeDetail(o)],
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
			card('Sonuç', `${stats}${table(['Sipariş', 'Tarih', 'Sonuç', 'Ayrıntı'], rows, 'Bu tarihten itibaren sipariş yok.')}${applyForm}`),
			card('Yeni deneme', backfillForm(params.since, params.limit)),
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
	error: { label: 'HATA', tone: 'error', filter: 'faturasiz' },
	invoiced_draft: { label: 'Fatura var, resmileşmedi', tone: 'info', filter: 'resmilesmemis' },
	invoiced_formalized: { label: 'Resmileşti', tone: 'success', filter: null },
};

const E_DOC: Record<string, string> = { e_archives: 'e-Arşiv', e_invoices: 'e-Fatura', e_smms: 'e-SMM' };

const money = (s: string): string => {
	const n = Number(s);
	return Number.isFinite(n) ? new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY' }).format(n) : esc(s);
};

function invoiceDetail(r: OrderInvoiceRow): string {
	if (r.state === 'error') return `<span class="text-red-600 dark:text-red-500">${esc(r.error ?? '')}</span>`;
	if (r.state === 'ambiguous') return `${r.candidates} olası fatura (aynı müşteri, aynı tutar)`;
	if (r.state === 'no_contact') return `<a class="${LINK}" href="/admin/backfill?since=${esc(r.date)}">Müşteriyi aktar</a>`;
	if (!r.invoice) return '';
	const no = r.invoice.invoiceNo ? `${esc(r.invoice.invoiceNo)} · ` : '';
	const by = r.invoice.matchedBy === 'order_no' ? 'Sipariş No ile' : 'tutar ile';
	const edoc = r.invoice.eDocumentType ? ` · ${esc(E_DOC[r.invoice.eDocumentType] ?? r.invoice.eDocumentType)}` : '';
	return `${no}#${esc(r.invoice.id)} <span class="text-gray-400">(${by}${edoc})</span>`;
}

export function renderInvoicesPage(rows: OrderInvoiceRow[], filter: InvoiceFilter, since: string | undefined): string {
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
<form method="GET" action="/admin/invoices" class="flex items-end gap-2"><input type="hidden" name="durum" value="${filter}"><div><label class="${LABEL}" for="since">Başlangıç (isteğe bağlı)</label><input class="${INPUT}" type="date" id="since" name="since" value="${esc(since ?? '')}"></div><button type="submit" class="${BUTTON_OUTLINE}">Uygula</button></form>
</div>`;

	const tableRows = visible.map((r) => ({
		cells: [esc(r.orderId), esc(r.date), money(r.total), badge(INVOICE_STATE[r.state].tone, INVOICE_STATE[r.state].label), invoiceDetail(r), r.contactId ? esc(r.contactId) : '—'],
	}));
	const emptyText = filter === 'faturasiz' ? 'Faturası olmayan sipariş yok.' : filter === 'resmilesmemis' ? 'Resmileşmemiş fatura yok.' : 'Sipariş yok.';

	const explain = `Eşleştirme: önce faturanın <b>Sipariş No</b> alanı Shopier sipariş ID'sine bakılır; yoksa aynı müşteride, sipariş tarihinde ya da sonrasında düzenlenmiş ve <b>genel toplamı sipariş toplamına eşit</b> fatura aranır. Birden fazla aday varsa "Kontrol et" gösterilir. Paraşüt'e yalnızca okuma isteği atılır.`;

	const createCta =
		n('no_invoice') > 0
			? `<div class="flex flex-wrap items-center gap-3"><a class="${BUTTON_PRIMARY}" href="/admin/invoices/create">Faturası olmayanlar için taslak fatura oluştur</a><span class="text-sm text-gray-500 dark:text-gray-400">Önce önizleme açılır; Paraşüt'e yalnızca onayla yazılır. Resmileştirme yapılmaz.</span></div>`
			: '';

	return renderLayout({
		title: 'Fatura durumu',
		active: 'invoices',
		body: [metrics, createCta, card('Ödenmiş Shopier siparişleri', `${filterBar}${table(['Sipariş', 'Tarih', 'Tutar', 'Durum', 'Paraşüt faturası', 'Müşteri'], tableRows, emptyText)}`, explain)].join(''),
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
};

const num = (n: number, digits = 2) => new Intl.NumberFormat('tr-TR', { minimumFractionDigits: digits, maximumFractionDigits: 6 }).format(n);

function draftDetail(o: DraftOutcome): string {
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
			return `Paraşüt fatura #${esc(o.invoiceId)}${o.productsCreated.length ? ` · ${o.productsCreated.length} yeni Paraşüt ürünü (${o.productsCreated.map(esc).join(', ')})` : ''}${
				o.totalMatches === false
					? ` · <span class="text-amber-600 dark:text-orange-400">Paraşüt toplamı ${money(o.parasutTotal ?? '')}: sipariş toplamından farklı, kontrol edin</span>`
					: o.totalMatches === true
						? ' · toplam tutuyor'
						: ''
			}`;
		case 'already_exists':
			return `Paraşüt fatura #${esc(o.invoiceId)}`;
		case 'skipped':
			return `${esc(SKIP_LABEL[o.reason] ?? o.reason)}${o.detail && o.reason !== 'has_discount' ? ` · ${esc(o.detail)}` : ''}`;
		case 'error':
			return `<span class="text-red-600 dark:text-red-500">${esc(o.error)}</span>`;
		default:
			return '';
	}
}

export function renderDraftInvoicesPage(result: DraftResult, apply: boolean, vatRate: number): string {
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

	const rows = outcomes.map((o) => ({ cells: [esc(o.orderId), esc(o.date), money(o.total), badge(DRAFT[o.action].tone, DRAFT[o.action].label), draftDetail(o)] }));

	const forms =
		pending.length && !hasErrors && first
			? `<div class="flex flex-wrap gap-3">
<form method="POST" action="/admin/invoices/create"><input type="hidden" name="only" value="${esc(first)}"><button type="submit" class="${BUTTON_OUTLINE}">Önce yalnızca ${esc(first)} için oluştur</button></form>
<form method="POST" action="/admin/invoices/create"><button type="submit" class="${BUTTON_PRIMARY}">Kalan ${pending.length} sipariş için taslak oluştur</button></form>
</div>`
			: hasErrors
				? alert('error', 'Hata varken oluşturma kapalı', 'Hatalı satırları giderip sayfayı yenileyin.')
				: '';

	const info = `Faturası olmayan ödenmiş siparişler. Satırlar KDV dahil Shopier fiyatından <b>%${num(vatRate, 0)}</b> KDV ile net fiyata çevrilir; kargo ayrı satır. Her satır, kodu <b>SHOPIER-&lt;ürün ID&gt;</b> olan Paraşüt ürününe bağlanır; yoksa Shopier ürün adıyla oluşturulur. Düzenleme tarihi ve Sipariş No siparişten gelir. Zaten faturası olan <b>${result.alreadyInvoiced}</b> sipariş listede yok.${result.remaining ? ` Sırada bekleyen: <b>${result.remaining}</b> (tekrar çalıştırın).` : ''}`;

	return renderLayout({
		title: 'Taslak fatura oluşturma',
		active: 'invoices',
		headerExtra: modeBadge(!apply),
		body: [
			notice,
			card('Siparişler', `${table(['Sipariş', 'Tarih', 'Tutar', 'Sonuç', 'Ayrıntı'], rows, 'Faturası olmayan sipariş yok.')}${forms}`, info),
			`<p class="text-sm"><a class="${LINK}" href="/admin/invoices">← Fatura durumuna dön</a></p>`,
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

export function renderContactDefaultsPage(outcomes: FillOutcome[], apply: boolean, defaults: ContactDefaults): string {
	const rows = outcomes.map((o) => {
		const fields = 'fields' in o ? o.fields.map((f) => FIELD_LABEL[f]).join(', ') : '';
		const detail =
			o.action === 'error'
				? `<span class="text-red-600 dark:text-red-500">${esc(o.error)}</span>`
				: o.action === 'skip_has_relationships'
					? `${esc(o.detail)} · eksik: ${esc(fields)}`
					: esc(fields);
		return { cells: [esc(o.contactId), badge(FILL[o.action].tone, FILL[o.action].label), detail] };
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
<form method="POST" action="/admin/contacts/defaults"><input type="hidden" name="only" value="${esc(first)}"><button type="submit" class="${BUTTON_OUTLINE}">Önce yalnızca ${esc(first)} numaralı müşteriyi güncelle</button></form>
<form method="POST" action="/admin/contacts/defaults"><button type="submit" class="${BUTTON_PRIMARY}">Kalan ${pending.length} müşterinin hepsini güncelle</button></form>
</div>`
			: hasErrors
				? alert('error', 'Hata varken güncelleme kapalı')
				: '';

	const rules = `Yalnızca <b>boş</b> alanlar doldurulur: TCKN/VKN boşsa <b>${esc(defaults.taxNumber ?? '—')}</b>; il ve ilçe <b>ikisi de</b> boşsa <b>${esc(defaults.city ?? '—')} / ${esc(defaults.district ?? '—')}</b>. Dolu alanlara ve kategori ya da yetkili kişi bağlı kayıtlara dokunulmaz.`;

	return renderLayout({
		title: 'Eksik müşteri bilgileri',
		active: 'contact-defaults',
		headerExtra: modeBadge(!apply),
		body: [notice, card('Siparişlere bağlı müşteriler', `${table(['Paraşüt contact', 'Sonuç', 'Alanlar'], rows, 'Henüz işlenmiş sipariş yok.')}${forms}`, rules)].join(''),
	});
}
