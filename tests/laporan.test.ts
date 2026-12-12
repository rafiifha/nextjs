import { afterAll, beforeAll, expect, it } from 'vitest';
import { filterByDate, filterSold, localDateKey } from '@/lib/sales-report';

const zonaAsli = process.env.TZ;
beforeAll(() => {
  process.env.TZ = 'Asia/Jakarta';
});
afterAll(() => {
  if (zonaAsli === undefined) delete process.env.TZ;
  else process.env.TZ = zonaAsli;
});

it('hanya pesanan yang sudah dibayar dihitung sebagai penjualan', () => {
  const semua = ['pending', 'paid', 'processing', 'shipped', 'delivered', 'cancelled', 'expired'];
  expect(filterSold(semua.map((status) => ({ status }))).map((o) => o.status)).toEqual([
    'paid', 'processing', 'shipped', 'delivered',
  ]);
});

it('batas hari mengikuti WIB, termasuk transaksi sebelum jam 07.00', () => {
  const orders = [
    { id: 'kemarin 23.59', createdAt: '2026-12-11T16:59:00Z' },
    { id: 'hari ini 06.30', createdAt: '2026-12-11T23:30:00Z' },
    { id: 'hari ini 23.59', createdAt: '2026-12-12T16:59:59.500Z' },
    { id: 'besok 00.00', createdAt: '2026-12-12T17:00:00Z' },
  ];
  expect(filterByDate(orders, '2026-12-12', '2026-12-12').map((o) => o.id)).toEqual(['hari ini 06.30', 'hari ini 23.59']);
  expect(localDateKey('2026-12-11T23:30:00Z')).toBe('2026-12-12');
});
