import { BUTTON_OUTLINE, esc, ICON } from './components';
import styles from './styles.generated';

export type NavKey = 'home' | 'invoices' | 'backfill' | 'contact-review' | 'contact-defaults';

const NAV: Array<{ key: NavKey; href: string; label: string; icon: string }> = [
	{ key: 'home', href: '/admin', label: 'Genel durum', icon: ICON.home },
	{ key: 'invoices', href: '/admin/invoices', label: 'Fatura durumu', icon: ICON.receipt },
	{ key: 'backfill', href: '/admin/backfill', label: 'Müşteri aktarımı', icon: ICON.users },
	{ key: 'contact-review', href: '/admin/contacts/review', label: 'Müşteri onayı', icon: ICON.link },
	{ key: 'contact-defaults', href: '/admin/contacts/defaults', label: 'Eksik müşteri bilgileri', icon: ICON.idCard },
];

function sidebarNav(active: NavKey): string {
	return NAV.map(
		(n) =>
			`<li><a href="${n.href}" class="group menu-item ${n.key === active ? 'menu-item-active' : 'menu-item-inactive'}"${n.key === active ? ' aria-current="page"' : ''}><span class="${n.key === active ? 'menu-item-icon-active' : 'menu-item-icon-inactive'}">${n.icon}</span><span>${esc(n.label)}</span></a></li>`,
	).join('');
}

function mobileNav(active: NavKey): string {
	return NAV.map(
		(n) =>
			`<a href="${n.href}" class="shrink-0 rounded-lg px-3 py-2 text-sm font-medium ${n.key === active ? 'bg-brand-50 text-brand-500 dark:bg-brand-500/[0.12] dark:text-brand-400' : 'text-gray-700 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-white/5'}"${n.key === active ? ' aria-current="page"' : ''}>${esc(n.label)}</a>`,
	).join('');
}

const wordmark = `<a href="/admin" class="flex items-center gap-2.5"><span class="flex size-8 items-center justify-center rounded-lg bg-brand-500 text-sm font-semibold text-white">SP</span><span class="text-base font-semibold text-gray-800 dark:text-white/90">Shopier → Paraşüt</span></a>`;

function documentHead(title: string): string {
	return `<!doctype html>
<html lang="tr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>${esc(title)} · Shopier → Paraşüt</title>
<script>if(matchMedia('(prefers-color-scheme: dark)').matches)document.documentElement.classList.add('dark')</script>
<style>${styles}</style>
</head>`;
}

/** Menüsüz tek kart sayfası (giriş). `content` güvenilir HTML olmalı. */
export function renderBarePage(title: string, content: string): string {
	return `${documentHead(title)}
<body class="bg-gray-50 dark:bg-gray-900">
<main class="flex min-h-screen items-center justify-center p-4">
<div class="w-full max-w-md">
<div class="mb-8 flex justify-center">${wordmark}</div>
${content}
</div>
</main>
</body>
</html>`;
}

export interface LayoutOptions {
	title: string;
	active: NavKey;
	/** Güvenilir (sunucuda üretilmiş, kaçırılmış) HTML. */
	body: string;
	/** Başlığın sağında gösterilecek küçük HTML (ör. mod rozeti). */
	headerExtra?: string;
}

/**
 * TailAdmin uygulama iskeleti: masaüstünde sabit sol menü, mobilde üst barda
 * yatay menü. JavaScript yok; yalnızca sistem koyu modunu .dark sınıfına
 * çeviren tek satırlık bir betik var.
 */
export function renderLayout({ title, active, body, headerExtra = '' }: LayoutOptions): string {
	return `${documentHead(title)}
<body class="dark:bg-gray-900">
<a class="sr-only" href="#main-content">Ana içeriğe geç</a>
<div class="flex h-screen overflow-hidden">
<aside class="hidden h-screen w-72.5 shrink-0 flex-col border-r border-gray-200 bg-white px-5 xl:flex dark:border-gray-800 dark:bg-black" aria-label="Yan menü">
<div class="flex items-center gap-2 pt-5 pb-8">${wordmark}</div>
<nav class="no-scrollbar flex flex-1 flex-col overflow-y-auto" aria-label="Yönetim menüsü">
<h3 class="mb-4 text-xs leading-5 text-gray-400 uppercase">Menü</h3>
<ul class="mb-6 flex flex-col gap-1">${sidebarNav(active)}</ul>
</nav>
<p class="pb-5 text-xs text-gray-400">Yalnızca yönetici. Müşterilerin yalnızca ad soyadı gösterilir.</p>
</aside>
<div class="relative flex flex-1 flex-col overflow-x-hidden overflow-y-auto">
<header class="sticky top-0 z-99 flex w-full shrink-0 flex-col border-b border-gray-200 bg-white dark:border-gray-800 dark:bg-gray-900">
<div class="flex items-center justify-between gap-3 px-4 py-3 xl:px-6 xl:py-4">
<div class="xl:hidden">${wordmark}</div>
<p class="hidden text-sm text-gray-500 xl:block dark:text-gray-400">Shopier siparişlerinden Paraşüt kayıtları</p>
<div class="flex items-center gap-4">
<a href="/parasut/status" class="hidden text-sm text-gray-500 hover:text-gray-800 sm:inline dark:text-gray-400 dark:hover:text-white">Bağlantı durumu (JSON)</a>
<form method="POST" action="/admin/logout"><button type="submit" class="${BUTTON_OUTLINE}">Çıkış</button></form>
</div>
</div>
<nav class="no-scrollbar flex gap-1 overflow-x-auto border-t border-gray-100 px-3 py-2 xl:hidden dark:border-gray-800" aria-label="Yönetim menüsü">${mobileNav(active)}</nav>
</header>
<main id="main-content">
<div class="mx-auto max-w-(--breakpoint-2xl) p-4 pb-20 md:p-6 md:pb-6">
<div class="mb-6 flex flex-wrap items-center justify-between gap-3">
<h2 class="text-xl font-semibold text-gray-800 dark:text-white/90">${esc(title)}</h2>
${headerExtra}
</div>
<div class="space-y-6">${body}</div>
</div>
</main>
</div>
</div>
</body>
</html>`;
}
