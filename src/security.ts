import { readSessionCookie, safeNext, verifySessionToken } from './admin/session';

const encoder = new TextEncoder();

/**
 * Sabit zamanlı string karşılaştırması. İki tarafı önce SHA-256 ile özetler,
 * böylece uzunluk farkı da zamanlamadan sızmaz.
 */
export async function timingSafeEqualString(a: string, b: string): Promise<boolean> {
	const [ha, hb] = await Promise.all([
		crypto.subtle.digest('SHA-256', encoder.encode(a)),
		crypto.subtle.digest('SHA-256', encoder.encode(b)),
	]);
	return crypto.subtle.timingSafeEqual(ha, hb);
}

/** Giriş formunda şifre yöneticileri için gizli kullanıcı adı. */
export const ADMIN_USERNAME = 'admin';

/** /admin/login'de girilen şifreyi ADMIN_PASSWORD ile sabit zamanlı karşılaştırır. Secret tanımlı değilse false. */
export async function isAdminPassword(given: string, adminPassword: string | undefined): Promise<boolean> {
	if (!adminPassword || !given) return false;
	return timingSafeEqualString(given, adminPassword);
}

/** Geçerli panel oturum çerezi var mı. Secret tanımlı değilse her isteği reddeder. */
export async function isAuthorizedAdmin(request: Request, adminPassword: string | undefined, now = Date.now()): Promise<boolean> {
	const token = readSessionCookie(request);
	return token ? verifySessionToken(token, adminPassword, now) : false;
}

/**
 * Panel formlarında POST yalnızca aynı kökenden kabul edilir (CSRF). Oturum çerezi
 * SameSite=Strict olsa da bu kontrol ikinci savunma hattı olarak kalır.
 * Bazı referrer politikalarında tarayıcı Origin'i "null" gönderir; o durumda
 * sayfanın değiştiremediği Sec-Fetch-Site başlığına bakılır.
 */
export function isSameOriginPost(req: Request, url: URL): boolean {
	const origin = req.headers.get('Origin');
	if (origin === url.origin) return true;
	if (origin === null || origin === 'null') return req.headers.get('Sec-Fetch-Site') === 'same-origin';
	return false;
}

/**
 * Oturumsuz istek: sayfa açılışında (GET) giriş sayfasına, dönüş adresiyle
 * yönlendirir; POST'lar 401 alır (form tekrar gönderilmesin).
 */
export function unauthorizedResponse(req: Request): Response {
	if (req.method === 'GET' || req.method === 'HEAD') {
		const url = new URL(req.url);
		const next = safeNext(url.pathname + url.search, url.origin);
		return new Response(null, { status: 302, headers: { Location: `/admin/login?next=${encodeURIComponent(next)}`, 'Cache-Control': 'no-store' } });
	}
	return new Response('Oturum yok ya da süresi doldu. /admin/login adresinden tekrar giriş yapın.', {
		status: 401,
		headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
	});
}
