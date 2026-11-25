// TailAdmin (MIT) bileşenlerinin JS'siz, sunucu tarafı karşılıkları.
// Sınıf adları TailAdmin partial'larından birebir alındı; Tailwind derleyicisi
// bu dosyayı tarayarak CSS'i üretir, bu yüzden sınıf adları tam string olarak
// yazılmalı (birleştirilerek üretilmemeli).

export const esc = (s: string): string => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

export type Tone = 'brand' | 'success' | 'error' | 'warning' | 'info' | 'gray';

const BADGE: Record<Tone, string> = {
	brand:
		'inline-flex h-6 w-fit shrink-0 items-center justify-center gap-1 rounded-lg bg-brand-50 px-2.5 py-0.5 text-sm font-medium whitespace-nowrap text-brand-500 dark:bg-brand-500/15 dark:text-brand-400',
	success:
		'inline-flex h-6 w-fit shrink-0 items-center justify-center gap-1 rounded-lg bg-green-50 px-2.5 py-0.5 text-sm font-medium whitespace-nowrap text-green-600 dark:bg-green-500/15 dark:text-green-500',
	error:
		'inline-flex h-6 w-fit shrink-0 items-center justify-center gap-1 rounded-lg bg-red-50 px-2.5 py-0.5 text-sm font-medium whitespace-nowrap text-red-600 dark:bg-red-500/15 dark:text-red-500',
	warning:
		'inline-flex h-6 w-fit shrink-0 items-center justify-center gap-1 rounded-lg bg-amber-50 px-2.5 py-0.5 text-sm font-medium whitespace-nowrap text-amber-600 dark:bg-amber-500/15 dark:text-orange-400',
	info: 'inline-flex h-6 w-fit shrink-0 items-center justify-center gap-1 rounded-lg bg-sky-50 px-2.5 py-0.5 text-sm font-medium whitespace-nowrap text-sky-500 dark:bg-sky-500/15 dark:text-sky-500',
	gray: 'inline-flex h-6 w-fit shrink-0 items-center justify-center gap-1 rounded-lg bg-gray-100 px-2.5 py-0.5 text-sm font-medium whitespace-nowrap text-gray-700 dark:bg-white/5 dark:text-white/80',
};

export const badge = (tone: Tone, text: string): string => `<span class="${BADGE[tone]}">${esc(text)}</span>`;

type AlertTone = 'success' | 'warning' | 'error' | 'info';

const ALERT_BOX: Record<AlertTone, string> = {
	success: 'rounded-xl border border-green-500 bg-green-50 p-4 text-start text-sm text-gray-700 dark:border-green-500/30 dark:bg-green-500/10 dark:text-gray-300',
	warning: 'rounded-xl border border-amber-500 bg-amber-50 p-4 text-start text-sm text-gray-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-gray-300',
	error: 'rounded-xl border border-red-500 bg-red-50 p-4 text-start text-sm text-gray-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-gray-300',
	info: 'rounded-xl border border-sky-500 bg-sky-50 p-4 text-start text-sm text-gray-700 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-gray-300',
};

const ALERT_ICON_WRAP: Record<AlertTone, string> = {
	success: 'mt-0.5 text-green-500 dark:text-green-400',
	warning: 'mt-0.5 text-amber-500 dark:text-amber-400',
	error: 'mt-0.5 text-red-500 dark:text-red-400',
	info: 'mt-0.5 text-sky-500 dark:text-sky-400',
};

const ALERT_ICON: Record<AlertTone, string> = {
	success: '<circle cx="12" cy="12" r="10"/><path d="M16 9l-5.5 5.5L8 12"/>',
	warning: '<path d="M21.73 18l-8-14a2 2 0 00-3.48 0l-8 14A2 2 0 004 21h16a2 2 0 001.73-3M12 9v4M12 17h.01"/>',
	error: '<circle cx="12" cy="12" r="10"/><path d="M15 9l-6 6M9 9l6 6"/>',
	info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
};

/** `bodyHtml` güvenilir (sunucuda üretilmiş) HTML olmalı. */
export function alert(tone: AlertTone, title: string, bodyHtml = ''): string {
	return `<div class="${ALERT_BOX[tone]}" role="${tone === 'error' ? 'alert' : 'status'}"><div class="flex items-start gap-3"><div class="${ALERT_ICON_WRAP[tone]}"><svg class="size-5" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ALERT_ICON[tone]}</svg></div><div><h4 class="text-base font-medium text-gray-800 dark:text-white/90">${esc(title)}</h4>${bodyHtml ? `<div class="mt-1 text-sm text-gray-500 dark:text-gray-400">${bodyHtml}</div>` : ''}</div></div></div>`;
}

export const BUTTON_PRIMARY =
	'inline-flex items-center justify-center gap-2 rounded-[10px] border border-transparent bg-brand-500 px-4 py-2.5 text-sm font-medium text-white shadow-theme-xs transition-all outline-none select-none hover:bg-brand-600 focus-visible:ring-3 focus-visible:ring-brand-500/20 focus-visible:outline-hidden active:translate-y-px disabled:pointer-events-none disabled:bg-brand-200 dark:bg-brand-500 dark:hover:bg-brand-600';

export const BUTTON_OUTLINE =
	'inline-flex items-center justify-center gap-2 rounded-[10px] border border-gray-300 bg-transparent px-4 py-2.5 text-sm font-medium text-gray-700 shadow-theme-xs transition-all outline-none select-none hover:bg-gray-50 hover:text-gray-800 focus-visible:ring-3 focus-visible:ring-gray-300/50 focus-visible:outline-hidden active:translate-y-px dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700/50 dark:hover:text-white';

export const INPUT =
	'h-11 w-full min-w-0 rounded-[10px] border border-gray-300 bg-white px-4 py-2.5 text-sm font-normal text-gray-800 shadow-theme-xs outline-hidden transition-colors placeholder:text-gray-400 focus:border-brand-300 focus:ring-3 focus:ring-brand-500/20 dark:border-gray-700 dark:bg-gray-900 dark:text-white/90 dark:placeholder:text-gray-500 dark:focus:border-brand-500/40';

export const LABEL = 'mb-1.5 block text-sm font-medium text-gray-700 dark:text-gray-400';

export const LINK = 'font-medium text-brand-500 underline-offset-4 hover:underline dark:text-brand-400';

/** TailAdmin kart: başlık + gövde. */
export function card(title: string, bodyHtml: string, description?: string): string {
	return `<section class="rounded-2xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-white/3"><div class="px-6 py-5"><h3 class="text-base font-medium text-gray-800 dark:text-white/90">${esc(title)}</h3>${description ? `<p class="mt-1 text-sm text-gray-500 dark:text-gray-400">${description}</p>` : ''}</div><div class="space-y-6 border-t border-gray-100 p-4 sm:p-6 dark:border-gray-800">${bodyHtml}</div></section>`;
}

/** TailAdmin basic table. Hücreler güvenilir HTML olmalı (esc ile kaçırılmış). */
export function table(headers: string[], rows: Array<{ cells: string[]; muted?: boolean }>, empty = 'Kayıt yok.'): string {
	const head = headers.map((h) => `<th class="px-5 py-3 text-start text-xs font-medium text-gray-500 sm:px-6 dark:text-gray-400">${esc(h)}</th>`).join('');
	const body = rows.length
		? rows
				.map(
					(r) =>
						`<tr class="transition hover:bg-gray-50/50 dark:hover:bg-white/2">${r.cells
							.map((c, i) => `<td class="px-5 py-4 text-start text-sm sm:px-6 ${i === 0 ? 'font-medium text-gray-800 dark:text-white/90' : 'text-gray-500 dark:text-gray-400'}">${c}</td>`)
							.join('')}</tr>`,
				)
				.join('')
		: `<tr><td colspan="${headers.length}" class="px-5 py-6 text-center text-sm text-gray-500 sm:px-6 dark:text-gray-400">${esc(empty)}</td></tr>`;
	return `<div class="overflow-hidden rounded-xl border border-gray-200 bg-white dark:border-white/5 dark:bg-white/3"><div class="max-w-full overflow-x-auto"><table class="min-w-full"><thead class="border-b border-gray-100 dark:border-white/5"><tr>${head}</tr></thead><tbody class="divide-y divide-gray-100 dark:divide-white/5">${body}</tbody></table></div></div>`;
}

/** TailAdmin ecommerce metric kartı. */
export function metric(label: string, value: string, iconSvg: string, badgeHtml = ''): string {
	return `<div class="rounded-2xl border border-gray-200 bg-white p-5 md:p-6 dark:border-gray-800 dark:bg-white/3"><div class="flex h-12 w-12 items-center justify-center rounded-xl bg-gray-100 text-gray-800 dark:bg-gray-800 dark:text-white/90">${iconSvg}</div><div class="mt-5 flex items-end justify-between gap-3"><div><span class="text-sm text-gray-500 dark:text-gray-400">${esc(label)}</span><h4 class="mt-2 text-title-sm font-bold text-gray-800 dark:text-white/90">${esc(value)}</h4></div>${badgeHtml}</div></div>`;
}

const svg = (paths: string) =>
	`<svg class="size-6" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;

export const ICON = {
	home: svg('<path d="M3 10.5L12 3l9 7.5V20a1 1 0 01-1 1h-5v-6h-6v6H4a1 1 0 01-1-1z"/>'),
	users: svg('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0113 0"/><path d="M16 4.5a3.5 3.5 0 010 7M21.5 20a6.5 6.5 0 00-4-6"/>'),
	idCard: svg('<rect x="2.5" y="5" width="19" height="14" rx="2"/><circle cx="8.5" cy="11" r="2"/><path d="M5.5 16a3 3 0 016 0M14 10h5M14 13.5h4"/>'),
	link: svg('<path d="M10 14a4.5 4.5 0 006.4 0l3-3a4.5 4.5 0 00-6.4-6.4l-1 1"/><path d="M14 10a4.5 4.5 0 00-6.4 0l-3 3a4.5 4.5 0 006.4 6.4l1-1"/>'),
	clock: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
	box: svg('<path d="M21 8l-9-5-9 5v8l9 5 9-5z"/><path d="M3 8l9 5 9-5M12 13v8"/>'),
	receipt: svg('<path d="M5 3h14v18l-3-2-2 2-2-2-2 2-2-2-3 2z"/><path d="M9 8h6M9 12h6M9 16h3"/>'),
	alertCircle: svg('<circle cx="12" cy="12" r="9"/><path d="M12 8v4M12 16h.01"/>'),
	check: svg('<circle cx="12" cy="12" r="9"/><path d="M8.5 12.5l2.5 2.5 4.5-5"/>'),
};

/** TailAdmin sekme grubu (button-group görünümü); bağlantı tabanlı, JS'siz. */
export function tabs(items: Array<{ href: string; label: string; active: boolean; count?: number }>): string {
	return `<nav class="inline-flex flex-wrap rounded-[10px] border border-gray-300 bg-white p-0.5 shadow-theme-xs dark:border-gray-700 dark:bg-gray-800" aria-label="Filtre">${items
		.map(
			(t) =>
				`<a href="${t.href}" class="inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition ${t.active ? 'bg-gray-100 text-gray-900 dark:bg-white/10 dark:text-white' : 'text-gray-500 hover:text-gray-800 dark:text-gray-400 dark:hover:text-white'}"${t.active ? ' aria-current="page"' : ''}>${esc(t.label)}${t.count === undefined ? '' : ` <span class="rounded-full bg-gray-200 px-2 text-xs text-gray-700 dark:bg-white/10 dark:text-gray-300">${t.count}</span>`}</a>`,
		)
		.join('')}</nav>`;
}
