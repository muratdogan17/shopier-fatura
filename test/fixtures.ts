import type { ShopierContactInfo, ShopierOrder } from '../src/shopier/types';

/** Gerçek Shopier yanıtıyla aynı şekilde, tamamen uydurma verili sipariş. */
export function makeOrder(overrides: Partial<ShopierOrder> = {}, shipping: Partial<ShopierContactInfo> = {}): ShopierOrder {
	return {
		id: '400000001',
		dateCreated: '2026-11-18T10:15:00+0300',
		status: 'fulfilled',
		paymentStatus: 'paid',
		paymentMethod: 'creditCard',
		currency: 'TRY',
		installments: false,
		lineItems: [{ productId: '12345678', title: 'Örnek Ürün', type: 'digital', quantity: 1, price: '250.00', total: '250.00', options: [], selection: [] }],
		shippingInfo: {
			firstName: 'Ayşe',
			lastName: 'Örnek',
			email: '  Ayse.Ornek@Example.COM ',
			phone: '+90 555 000 00 00',
			address: 'Örnek Mah. Test Sok. No:1',
			city: 'İstanbul',
			district: 'Kadıköy',
			postcode: '34000',
			state: '',
			country: 'Türkiye',
			company: 'Bireysel',
			nationalId: '',
			...shipping,
		},
		billingInfo: {},
		totals: { subtotal: '250.00', discount: '0.00', shipping: '0.00', total: '250.00' },
		fulfillments: [],
		discounts: [],
		refunds: [],
		returns: [],
		...overrides,
	};
}

/** KVNamespace'in get/put alt kümesi; yazılanları kaydeder. */
export class MemoryKv {
	readonly map = new Map<string, string>();
	readonly puts: string[] = [];
	async get(key: string): Promise<string | null> {
		return this.map.get(key) ?? null;
	}
	async put(key: string, value: string): Promise<void> {
		this.puts.push(key);
		this.map.set(key, value);
	}
	async delete(key: string): Promise<void> {
		this.map.delete(key);
	}
}
