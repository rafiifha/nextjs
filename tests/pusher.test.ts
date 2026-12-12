import { expect, it, vi } from 'vitest';

vi.unmock('@/services/pusherService');
vi.mock('pusher', () => ({
  default: class {
    trigger = async () => {
      throw new Error('Pusher mati');
    };
  },
}));

// Pesanan sudah tersimpan saat notifikasi dikirim. Kalau error ini diteruskan, kasir melihat "gagal" lalu mengulang transaksi.
it('gangguan Pusher tidak menggagalkan transaksi yang sudah tersimpan', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const { triggerOrderEvent } = await import('@/services/pusherService');
  await expect(triggerOrderEvent('order-created', { id: 1 })).resolves.toBeUndefined();
});
