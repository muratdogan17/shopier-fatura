/**
 * Webhook'un şeklini öğrenmek için kişisel veri içermeyen özet:
 * header adları, imza header'ının uzunluğu ve karakter sınıfı (hex/base64),
 * gövdenin JSON alan yolları ve tipleri. Hiçbir değer loglanmaz
 * (yalnızca olay türü gibi bilinen header'lar).
 */
export function describeWebhookForLog(headers: Headers, body: string) {
	const signature = headers.get('Shopier-Signature');
	return {
		headerNames: [...headers.keys()].sort(),
		event: headers.get('Shopier-Event') ?? headers.get('X-Shopier-Event') ?? null,
		signature: signature
			? {
					length: signature.length,
					charset: /^[0-9a-f]+$/i.test(signature) ? 'hex' : /^[A-Za-z0-9+/]+=*$/.test(signature) ? 'base64' : /^[A-Za-z0-9_-]+$/.test(signature) ? 'base64url' : 'other',
					hasPrefix: signature.includes('='), // örn. "sha256=..." biçimi
				}
			: null,
		bodyLength: body.length,
		bodyPaths: jsonPaths(body),
	};
}

function jsonPaths(body: string): string[] | 'not-json' {
	let parsed: unknown;
	try {
		parsed = JSON.parse(body);
	} catch {
		return 'not-json';
	}
	const out = new Set<string>();
	const walk = (v: unknown, path: string) => {
		if (Array.isArray(v)) {
			out.add(`${path || '$'}: array`);
			v.forEach((item) => walk(item, `${path}[]`));
		} else if (v !== null && typeof v === 'object') {
			out.add(`${path || '$'}: object`);
			for (const [k, child] of Object.entries(v)) walk(child, path ? `${path}.${k}` : k);
		} else {
			out.add(`${path}: ${v === null ? 'null' : typeof v}`);
		}
	};
	walk(parsed, '');
	return [...out].sort();
}
