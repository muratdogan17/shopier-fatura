import { describe, expect, it } from 'vitest';
import { isSameOriginPost } from '../src/security';

const url = new URL('https://shopier-fatura.example.workers.dev/admin/invoices/create');
const req = (headers: Record<string, string>) => new Request(url, { method: 'POST', headers });

describe('isSameOriginPost', () => {
	it.each([
		['aynı Origin', { Origin: 'https://shopier-fatura.example.workers.dev' }, true],
		// Regresyon: Referrer-Policy no-referrer iken tarayıcı Origin'i "null" gönderiyor (2026-11-24, "Geçersiz köken").
		['Origin "null" + Sec-Fetch-Site same-origin', { Origin: 'null', 'Sec-Fetch-Site': 'same-origin' }, true],
		['Origin yok + Sec-Fetch-Site same-origin', { 'Sec-Fetch-Site': 'same-origin' }, true],
		['başka Origin', { Origin: 'https://kotu.example' }, false],
		['başka Origin + sahte Sec-Fetch-Site', { Origin: 'https://kotu.example', 'Sec-Fetch-Site': 'same-origin' }, false],
		['Origin "null" + cross-site', { Origin: 'null', 'Sec-Fetch-Site': 'cross-site' }, false],
		['Origin "null" + same-site (alt alan adı)', { Origin: 'null', 'Sec-Fetch-Site': 'same-site' }, false],
		['hiçbir başlık yok', {}, false],
		['http şeması', { Origin: 'http://shopier-fatura.example.workers.dev' }, false],
	])('%s → %s', (_name, headers, expected) => {
		expect(isSameOriginPost(req(headers), url)).toBe(expected);
	});
});
