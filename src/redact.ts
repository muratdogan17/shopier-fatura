/**
 * Dış servis hata mesajlarını loglamadan/göstermeden önce kişisel veriden arındırır:
 * e-postalar ve 7+ haneli sayı dizileri (telefon, TCKN/VKN, IBAN parçaları) maskelenir.
 * Kısa sayılar (tutar, KDV oranı, satır no) korunur.
 */
export function redactText(s: string, max = 300): string {
	return s
		.replace(/[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+/g, '[e-posta]')
		.replace(/\+?\d[\d\s().-]{5,}\d/g, (m) => (m.replace(/\D/g, '').length >= 7 ? '[numara]' : m))
		.slice(0, max);
}

/** JSON değerinin yalnızca yapısı (alan yolları ve tipleri); hiçbir değer içermez. */
export function jsonShape(value: unknown, limit = 60): string[] {
	const out = new Set<string>();
	const walk = (v: unknown, path: string) => {
		if (out.size >= limit) return;
		if (Array.isArray(v)) {
			out.add(`${path || '$'}: array`);
			v.slice(0, 5).forEach((item) => walk(item, `${path}[]`));
		} else if (v !== null && typeof v === 'object') {
			out.add(`${path || '$'}: object`);
			for (const [k, child] of Object.entries(v)) walk(child, path ? `${path}.${k}` : k);
		} else {
			out.add(`${path}: ${v === null ? 'null' : typeof v}`);
		}
	};
	walk(value, '');
	return [...out].sort();
}
