import { describe, expect, it } from 'vitest';
import { isIsoDate, parseSince, rangeView } from '../src/dates';

// TR 2026-12-02 12:00
const NOW = new Date('2026-12-02T09:00:00Z');

describe('tarih aralığı', () => {
	it('since boşsa son 7 gün', () => {
		expect(parseSince(null, NOW)).toEqual({ since: '2026-11-25' });
		expect(parseSince('', NOW)).toEqual({ since: '2026-11-25' });
	});
	it('geçerli tarih aynen; bozuk ya da gelecekteki tarih hata', () => {
		expect(parseSince('2026-06-01', NOW)).toEqual({ since: '2026-06-01' });
		expect(parseSince('2026-12-02', NOW)).toEqual({ since: '2026-12-02' });
		expect(parseSince('2026-12-03', NOW)).toHaveProperty('error');
		expect(parseSince('dun', NOW)).toHaveProperty('error');
		expect(parseSince('2026-02-30', NOW)).toHaveProperty('error');
	});
	it('isIsoDate takvimde olmayan günü reddeder', () => {
		expect(isIsoDate('2024-02-29')).toBe(true);
		expect(isIsoDate('2026-02-29')).toBe(false);
		expect(isIsoDate('2026-1-01')).toBe(false);
	});
	it('hazır aralıklar: 7 gün, 2 hafta, 1 ay (30 gün), 2 ay (60 gün)', () => {
		expect(rangeView('2026-11-25', NOW).presets).toEqual([
			{ label: 'Son 7 gün', since: '2026-11-25' },
			{ label: 'Son 2 hafta', since: '2026-11-18' },
			{ label: 'Son 1 ay', since: '2026-11-02' },
			{ label: 'Son 2 ay', since: '2026-10-03' },
		]);
	});
});
