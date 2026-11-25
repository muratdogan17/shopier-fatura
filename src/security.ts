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

export const ADMIN_USERNAME = 'admin';

/**
 * `Authorization: Basic ...` header'ını ADMIN_PASSWORD ile doğrular.
 * Secret tanımlı değilse her isteği reddeder.
 */
export async function isAuthorizedAdmin(request: Request, adminPassword: string | undefined): Promise<boolean> {
	if (!adminPassword) return false;
	const header = request.headers.get('Authorization');
	if (!header?.startsWith('Basic ')) return false;

	let decoded: string;
	try {
		decoded = atob(header.slice('Basic '.length).trim());
	} catch {
		return false;
	}
	const sep = decoded.indexOf(':');
	if (sep < 0) return false;

	const [userOk, passOk] = await Promise.all([
		timingSafeEqualString(decoded.slice(0, sep), ADMIN_USERNAME),
		timingSafeEqualString(decoded.slice(sep + 1), adminPassword),
	]);
	return userOk && passOk;
}

/**
 * Basic Auth ile korunan formlarda POST yalnızca aynı kökenden kabul edilir (CSRF):
 * tarayıcı Basic Auth bilgisini başka sitelerden gelen form gönderimlerine de ekler.
 * Bazı referrer politikalarında tarayıcı Origin'i "null" gönderir; o durumda
 * sayfanın değiştiremediği Sec-Fetch-Site başlığına bakılır.
 */
export function isSameOriginPost(req: Request, url: URL): boolean {
	const origin = req.headers.get('Origin');
	if (origin === url.origin) return true;
	if (origin === null || origin === 'null') return req.headers.get('Sec-Fetch-Site') === 'same-origin';
	return false;
}

export function unauthorizedResponse(): Response {
	return new Response('Yetkisiz', {
		status: 401,
		headers: {
			'WWW-Authenticate': 'Basic realm="shopier-fatura", charset="UTF-8"',
			'Cache-Control': 'no-store',
		},
	});
}
