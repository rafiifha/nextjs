/** Status pesanan yang uangnya sudah diterima. Pending, cancelled, dan expired bukan penjualan. */
const SOLD_STATUSES = ['paid', 'processing', 'shipped', 'delivered'];

/** Tanggal format YYYY-MM-DD menurut zona waktu perangkat. toISOString() memakai UTC, jadi sebelum jam 07.00 WIB hasilnya masih kemarin. */
export function localDateKey(date: Date | string): string {
  return new Date(date).toLocaleDateString('en-CA');
}

/** Pesanan yang dibuat dari tanggal awal sampai tanggal akhir, keduanya ikut dihitung. */
export function filterByDate<T extends { createdAt: string }>(orders: T[], startDate: string, endDate: string): T[] {
  if (!startDate || !endDate) return orders;
  return orders.filter((order) => {
    const key = localDateKey(order.createdAt);
    return key >= startDate && key <= endDate;
  });
}

export function filterSold<T extends { status: string }>(orders: T[]): T[] {
  return orders.filter((order) => SOLD_STATUSES.includes(order.status));
}
