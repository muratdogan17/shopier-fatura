import { describe, expect, it, vi } from 'vitest';
import { ShopierApiError } from '../../src/shopier/client';
import { checkSignatureVariants, diagnoseWebhook, findOrderIdCandidates, MAX_ORDER_PROBES } from '../../src/shopier/webhook-diagnose';

const enc = new TextEncoder();
const TOKEN = 'test-webhook-token';
const body = enc.encode(JSON.stringify({ id: '400000001', shippingInfo: { email: 'gizli@example.com', nationalId: '12345678901' } }));

async function hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
	const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
	return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));

describe('checkSignatureVariants', () => {
	it('utf8 anahtar + hex imza', async () => {
		const sig = hex(await hmac(enc.encode(TOKEN), body));
		expect((await checkSignatureVariants(body, sig, TOKEN)).matches).toEqual(['utf8/hex']);
		expect((await checkSignatureVariants(body, sig.toUpperCase(), TOKEN)).matches).toEqual(['utf8/hex']);
	});

	it('utf8 anahtar + base64 ve base64url imza', async () => {
		const mac = await hmac(enc.encode(TOKEN), body);
		expect((await checkSignatureVariants(body, b64(mac), TOKEN)).matches).toContain('utf8/base64');
		const url = b64(mac).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
		expect((await checkSignatureVariants(body, url, TOKEN)).matches).toContain('utf8/base64url');
	});

	it('"sha256=" önekli imza', async () => {
		const sig = hex(await hmac(enc.encode(TOKEN), body));
		const r = await checkSignatureVariants(body, `sha256=${sig}`, TOKEN);
		expect(r.prefixStripped).toBe(true);
		expect(r.matches).toEqual(['utf8/hex']);
	});

	it('hex token çözülmüş anahtar olarak kullanılıyorsa onu bulur', async () => {
		const hexToken = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
		const raw = Uint8Array.from(hexToken.match(/../g)!.map((h) => parseInt(h, 16)));
		const sig = hex(await hmac(raw, body));
		expect((await checkSignatureVariants(body, sig, hexToken)).matches).toEqual(['hex-decoded/hex']);
	});

	it('yanlış imza, gövde değişmiş, token yok, imza yok', async () => {
		const sig = hex(await hmac(enc.encode(TOKEN), body));
		expect((await checkSignatureVariants(body, 'ab'.repeat(32), TOKEN)).matches).toEqual([]);
		expect((await checkSignatureVariants(enc.encode('{"id":"1"}'), sig, TOKEN)).matches).toEqual([]);
		expect(await checkSignatureVariants(body, sig, undefined)).toMatchObject({ tokenConfigured: false, matches: [] });
		expect(await checkSignatureVariants(body, null, TOKEN)).toMatchObject({ signaturePresent: false, matches: [] });
	});
});

describe('findOrderIdCandidates', () => {
	it('id/orderId/order_id alanlarını bulur; TCKN, telefon gibi alanları almaz', () => {
		const found = findOrderIdCandidates({
			id: '400000001',
			data: { orderId: 400000002, order_id: 'abc', shippingInfo: { nationalId: '12345678901', phone: '905550000000' } },
			lineItems: [{ id: '5' }],
		});
		expect(found).toEqual([
			{ path: 'id', value: '400000001' },
			{ path: 'data.orderId', value: '400000002' },
		]);
	});
	it('JSON nesne değilse boş', () => {
		expect(findOrderIdCandidates([1, 2])).toEqual([]);
		expect(findOrderIdCandidates('x')).toEqual([]);
	});
});

describe('diagnoseWebhook', () => {
	const validHeaders = async (data: Uint8Array) => new Headers({ 'Shopier-Signature': hex(await hmac(enc.encode(TOKEN), data)) });

	it('imza tutmazsa Shopier’e hiç sorulmaz', async () => {
		const getOrder = vi.fn();
		const d = await diagnoseWebhook(body, new Headers({ 'Shopier-Signature': 'ab'.repeat(32) }), { token: TOKEN, getOrder, parseOrder: () => ({ ok: true }) });
		expect(d.probes).toBe('skipped_signature_mismatch');
		expect(d.orderIdPaths).toEqual(['id']);
		expect(getOrder).not.toHaveBeenCalled();
	});

	it('imza tutarsa GET /orders/{id} sonucu yalnızca durum olarak raporlanır; loga değer girmez', async () => {
		const getOrder = vi.fn(async (id: string) => ({ id, shippingInfo: { email: 'gizli@example.com' } }));
		const d = await diagnoseWebhook(body, await validHeaders(body), { token: TOKEN, getOrder, parseOrder: () => ({ ok: true }) });
		expect(getOrder).toHaveBeenCalledWith('400000001');
		expect(d.probes).toEqual([{ path: 'id', status: 200, idMatches: true, parsed: true }]);
		const logged = JSON.stringify(d);
		expect(logged).not.toContain('400000001');
		expect(logged).not.toContain('gizli');
		expect(logged).not.toContain('12345678901');
		expect(logged).not.toContain(TOKEN);
	});

	it('Shopier hata dönerse HTTP durumu raporlanır', async () => {
		const getOrder = vi.fn(async () => {
			throw new ShopierApiError(404);
		});
		const d = await diagnoseWebhook(body, await validHeaders(body), { token: TOKEN, getOrder, parseOrder: () => ({ ok: true }) });
		expect(d.probes).toEqual([{ path: 'id', status: 404, error: 'ShopierApiError' }]);
	});

	it(`en fazla ${MAX_ORDER_PROBES} aday sorulur`, async () => {
		const many = enc.encode(JSON.stringify({ id: '1', a: { id: '2' }, b: { id: '3' }, c: { id: '4' } }));
		const getOrder = vi.fn(async (id: string) => ({ id }));
		const d = await diagnoseWebhook(many, await validHeaders(many), { token: TOKEN, getOrder, parseOrder: () => ({ ok: false }) });
		expect(getOrder).toHaveBeenCalledTimes(MAX_ORDER_PROBES);
		expect(d.orderIdPaths).toHaveLength(4);
	});

	it('JSON olmayan gövde', async () => {
		const raw = enc.encode('a=1&b=2');
		const d = await diagnoseWebhook(raw, await validHeaders(raw), { token: TOKEN, getOrder: vi.fn(), parseOrder: () => ({ ok: true }) });
		expect(d.probes).toBe('skipped_not_json');
		expect(d.signature.matches).toEqual(['utf8/hex']);
	});
});
