/**
 * Panel oturumu: /admin/login'de şifre doğrulanınca verilen imzalı çerez.
 *
 * Sunucuda oturum kaydı tutulmaz (KV günlük yazma sınırı). Çerez yalnızca bitiş
 * zamanını ve onun HMAC-SHA256 imzasını taşır. İmza anahtarı ADMIN_PASSWORD'den
 * türetilir: şifre değişince tüm oturumlar geçersiz olur, ayrı secret gerekmez.
 */
const encoder = new TextEncoder();

/** __Host- öneki: Secure, Path=/ ve Domain'siz olmak zorunda (alt alan adlarından yazılamaz). */
export const SESSION_COOKIE = '__Host-sf_session';
export const SESSION_TTL_MS = 7 * 24 * 3600 * 1000;
const VERSION = 'v1';

const b64url = (buf: ArrayBuffer): string =>
	btoa(String.fromCharCode(...new Uint8Array(buf)))
		.replace(/\+/g, '-')
		.replace(/\//g, '_')
		.replace(/=+$/, '');

function fromB64url(s: string): Uint8Array | null {
	if (!/^[A-Za-z0-9_-]+$/.test(s)) return null;
	try {
		const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
		return Uint8Array.from(bin, (c) => c.charCodeAt(0));
	} catch {
		return null;
	}
}

async function sessionKey(password: string): Promise<CryptoKey> {
	const root = await crypto.subtle.importKey('raw', encoder.encode(password), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
	const derived = await crypto.subtle.sign('HMAC', root, encoder.encode('shopier-fatura/admin-session/v1'));
	return crypto.subtle.importKey('raw', derived, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

const payload = (exp: number) => encoder.encode(`${VERSION}.${exp}`);

export async function createSessionToken(password: string, now: number): Promise<string> {
	const exp = now + SESSION_TTL_MS;
	const sig = await crypto.subtle.sign('HMAC', await sessionKey(password), payload(exp));
	return `${VERSION}.${exp}.${b64url(sig)}`;
}

/** İmza sabit zamanlı doğrulanır (crypto.subtle.verify). Süresi dolmuş ya da bozuk çerez false. */
export async function verifySessionToken(token: string, password: string | undefined, now: number): Promise<boolean> {
	if (!password) return false;
	const parts = token.split('.');
	if (parts.length !== 3 || parts[0] !== VERSION || !/^\d{13,15}$/.test(parts[1])) return false;
	const exp = Number(parts[1]);
	if (exp <= now || exp > now + SESSION_TTL_MS + 60_000) return false;
	const sig = fromB64url(parts[2]);
	if (!sig || sig.length !== 32) return false;
	return crypto.subtle.verify('HMAC', await sessionKey(password), sig, payload(exp));
}

export function readSessionCookie(req: Request): string | null {
	const header = req.headers.get('Cookie');
	if (!header) return null;
	for (const part of header.split(';')) {
		const eq = part.indexOf('=');
		if (eq > 0 && part.slice(0, eq).trim() === SESSION_COOKIE) return part.slice(eq + 1).trim();
	}
	return null;
}

export const sessionCookieHeader = (token: string): string =>
	`${SESSION_COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`;

export const clearSessionCookieHeader = (): string => `${SESSION_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0`;

const NEXT_ALLOWED = /^\/(admin(\/[A-Za-z0-9/_-]*)?|parasut\/oauth\/start|parasut\/status)$/;

/** Girişten sonra dönülecek adres: yalnızca bu uygulamanın panel sayfaları (açık yönlendirme yok). */
export function safeNext(raw: string | null | undefined, origin: string): string {
	if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return '/admin';
	let url: URL;
	try {
		url = new URL(raw, origin);
	} catch {
		return '/admin';
	}
	if (url.origin !== origin || !NEXT_ALLOWED.test(url.pathname) || url.pathname === '/admin/login' || url.pathname === '/admin/logout') return '/admin';
	return url.pathname + url.search;
}
