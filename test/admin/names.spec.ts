import { describe, expect, it } from 'vitest';
import { displayName, orderNames } from '../../src/admin/names';
import { renderContactReviewPage, renderDraftInvoicesPage, renderInvoicesPage } from '../../src/admin/pages';
import { makeOrder } from '../fixtures';

describe('orderNames', () => {
	it('sipariş ID → ad soyad; bozuk siparişleri atlar', () => {
		const names = orderNames([
			makeOrder(),
			makeOrder({ id: '400000002' }, { firstName: '  Mehmet ', lastName: 'Deneme  Soyad ' }),
			makeOrder({ id: '400000003' }, { firstName: '', lastName: '' }),
			{ id: 'bozuk' },
		]);
		expect([...names]).toEqual([
			['400000001', 'Ayşe Örnek'],
			['400000002', 'Mehmet Deneme Soyad'],
		]);
	});
	it('displayName boşta null', () => {
		expect(displayName('   ')).toBeNull();
		expect(displayName(undefined)).toBeNull();
	});
});

describe('panelde ad soyad', () => {
	const names = new Map([['400000001', 'Ayşe <b>Örnek</b>']]);

	it('fatura durumu: ad önde, ID altında; ad HTML olarak kaçırılır', () => {
		const html = renderInvoicesPage([{ orderId: '400000001', date: '2026-11-18', total: '250.00', contactId: '61', state: 'no_invoice' }], 'hepsi', undefined, names);
		expect(html).toContain('Ayşe &#60;b&#62;Örnek&#60;/b&#62;</span><span class="block text-xs text-gray-400">400000001</span>');
		expect(html).not.toContain('<b>Örnek</b>');
	});

	it('adı bilinmeyen sipariş yalnızca ID ile görünür', () => {
		const html = renderInvoicesPage([{ orderId: '400000009', date: '2026-11-18', total: '250.00', contactId: null, state: 'no_contact' }], 'hepsi', undefined, names);
		expect(html).toContain('>400000009<');
	});

	it('müşteri onayı: siparişin adı görünür', () => {
		const html = renderContactReviewPage(
			[{ orderId: '400000001', orderDate: '2026-11-18', total: '250.00', candidates: [{ contactId: '61', email: 'empty', phone: 'same' }], at: '2026-11-30T00:00:00Z' }],
			undefined,
			new Map([['400000001', 'Ayşe Örnek']]),
		);
		expect(html).toContain('Ayşe Örnek');
	});

	it('taslak fatura: "önce yalnızca" butonunda ad ve ID', () => {
		const html = renderDraftInvoicesPage(
			{ outcomes: [{ orderId: '400000001', date: '2026-11-18', total: '250.00', action: 'will_create', lines: [] }], alreadyInvoiced: 0, remaining: 0 } as never,
			false,
			20,
			new Map([['400000001', 'Ayşe Örnek']]),
		);
		expect(html).toContain('Önce yalnızca Ayşe Örnek (400000001) için oluştur');
	});
});
