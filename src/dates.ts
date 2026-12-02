/**
 * Tarih yardımcıları. Panel ve Shopier siparişleri TR yerel tarihiyle çalışır
 * (Türkiye 2016'dan beri sabit UTC+3; Shopier tarihleri `+0300` ile gelir).
 */

/** now'dan `days` gün önce, TR saatine göre YYYY-MM-DD. */
export function trDateDaysAgo(now: Date, days: number): string {
	const d = new Date(now.getTime() - days * 24 * 3600 * 1000);
	return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul' }).format(d);
}

/** YYYY-MM-DD biçiminde ve takvimde var olan bir gün mü. */
export function isIsoDate(s: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
	const d = new Date(`${s}T00:00:00Z`);
	return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** Panelin tarih aralığı seçenekleri (karar 2026-12-02). İlki varsayılan. */
export const RANGE_PRESETS: ReadonlyArray<{ days: number; label: string }> = [
	{ days: 7, label: 'Son 7 gün' },
	{ days: 14, label: 'Son 2 hafta' },
	{ days: 30, label: 'Son 1 ay' },
	{ days: 60, label: 'Son 2 ay' },
];
export const DEFAULT_RANGE_DAYS = RANGE_PRESETS[0].days;

export interface RangeView {
	/** Seçili başlangıç tarihi (YYYY-MM-DD, TR). */
	since: string;
	presets: Array<{ label: string; since: string }>;
	/** Shopier listesi sayfa sınırına takıldı: en eski siparişler eksik. */
	truncated?: boolean;
}

/** ?since= değeri: boşsa varsayılan (son 7 gün); geçersiz ya da gelecekteyse hata. */
export function parseSince(raw: string | null | undefined, now: Date): { since: string } | { error: string } {
	const today = trDateDaysAgo(now, 0);
	if (!raw) return { since: trDateDaysAgo(now, DEFAULT_RANGE_DAYS) };
	if (!isIsoDate(raw)) return { error: 'Başlangıç tarihi YYYY-MM-DD olmalı.' };
	if (raw > today) return { error: 'Başlangıç tarihi bugünden sonra olamaz.' };
	return { since: raw };
}

export function rangeView(since: string, now: Date, truncated = false): RangeView {
	return { since, presets: RANGE_PRESETS.map((p) => ({ label: p.label, since: trDateDaysAgo(now, p.days) })), truncated };
}
