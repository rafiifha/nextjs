import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import jwt from 'jsonwebtoken';
import { prisma } from '@/lib/db';
import { generateToken } from '@/lib/auth';
import { pakasirService } from '@/services/pakasirService';
import { OrderService } from '@/app/services/OrderService';
import { POST as tandaiLunas } from '@/app/api/pesanan/[id]/pay/route';
import { PUT as ubahPesanan } from '@/app/api/pesanan/[id]/route';
import { POST as transaksiKasir } from '@/app/api/kasir/route';
import { POST as webhook } from '@/app/api/payment/pakasir/notify/route';

const HARGA = 15_000;
let variantId: number;
let orderId: number;

const params = () => ({ params: Promise.resolve({ id: String(orderId) }) });
const status = async () => (await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status;
const stok = async () => (await prisma.productVariant.findUniqueOrThrow({ where: { id: variantId } })).stockOffline;

// ID tetap per role; akunnya dibuat di beforeEach
const AKUN: Record<string, number> = { admin: 1, kasir: 2, kurir: 3, customer: 4 };

function kirim(body: unknown, role?: string, method = 'POST') {
  return new NextRequest('http://localhost/api', {
    method,
    headers: role ? { Authorization: `Bearer ${generateToken({ userId: AKUN[role], role })}` } : {},
    body: JSON.stringify(body),
  });
}

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await prisma.$executeRawUnsafe(
    'TRUNCATE "OrderItem","Order","ProductVariant","Product","Category","OtpVerification","User" RESTART IDENTITY CASCADE'
  );
  for (const [role, id] of Object.entries(AKUN)) {
    await prisma.user.create({ data: { id, name: role, email: `${role}@tes.id`, phone: `08${id}`, password: 'x', role } });
  }
  const category = await prisma.category.create({ data: { name: 'Beras', priceTypes: ['kg'] } });
  const product = await prisma.product.create({
    data: {
      name: 'Beras',
      categoryId: category.id,
      variants: { create: { priceType: 'kg', price: HARGA, stockOnline: 1, stockOffline: 1 } },
    },
    include: { variants: true },
  });
  variantId = product.variants[0].id;
  const order = await new OrderService().createOrder({
    customerName: 'Pembeli',
    customerPhone: '0800000000',
    paymentMethod: 'qris',
    deliveryMethod: 'pickup',
    items: [{ productId: product.id, variantId, priceType: 'kg', quantity: 1 }],
  });
  orderId = order.id;
});

afterAll(() => prisma.$disconnect());

describe('endpoint khusus admin dan kasir', () => {
  const kasus = [
    ['tandai lunas', (role?: string) => tandaiLunas(kirim({}, role), params())],
    ['ubah status', (role?: string) => ubahPesanan(kirim({ status: 'paid' }, role, 'PUT'), params())],
  ] as const;

  it.each(kasus)('%s: tanpa login 401, customer dan kurir 403, pesanan tidak berubah', async (_nama, panggil) => {
    expect((await panggil()).status).toBe(401);
    expect((await panggil('customer')).status).toBe(403);
    expect((await panggil('kurir')).status).toBe(403);
    expect(await status()).toBe('pending');
  });

  it.each(kasus)('%s: admin dan kasir boleh', async (_nama, panggil) => {
    expect((await panggil('kasir')).status).toBe(200);
    expect(await status()).toBe('paid');
    expect((await panggil('admin')).status).toBe(200);
  });

  it('transaksi kasir: hanya admin dan kasir', async () => {
    await prisma.productVariant.update({ where: { id: variantId }, data: { stockOnline: 5, stockOffline: 5 } });
    const { productId } = await prisma.productVariant.findUniqueOrThrow({ where: { id: variantId } });
    const body = {
      customerName: 'Umum',
      customerPhone: '-',
      paymentMethod: 'tunai',
      items: [{ productId, variantId, priceType: 'kg', quantity: 1 }],
    };
    expect((await transaksiKasir(kirim(body))).status).toBe(401);
    expect((await transaksiKasir(kirim(body, 'customer'))).status).toBe(403);
    expect(await stok()).toBe(5);
    expect((await transaksiKasir(kirim(body, 'kasir'))).status).toBe(201);
    expect(await stok()).toBe(4);
  });

  it('pesanan yang sudah selesai tidak bisa dikembalikan menjadi lunas', async () => {
    await prisma.order.update({ where: { id: orderId }, data: { status: 'delivered' } });
    expect((await tandaiLunas(kirim({}, 'kasir'), params())).status).toBe(400);
    expect(await status()).toBe('delivered');
  });

  it('token admin dan kasir berlaku 12 jam, customer 1 jam', () => {
    const umur = (role: string) => {
      const { exp, iat } = jwt.decode(generateToken({ userId: 1, role })) as { exp: number; iat: number };
      return (exp - iat) / 3600;
    };
    expect([umur('admin'), umur('kasir'), umur('customer')]).toEqual([12, 12, 1]);
  });
});

describe('webhook Pakasir', () => {
  const detail = vi.mocked(pakasirService.getTransactionDetail);
  const isi = (ubah = {}) => ({
    project: 'toko-tes',
    order_id: `INV-${orderId}`,
    amount: HARGA,
    status: 'completed',
    payment_method: 'qris',
    ...ubah,
  });
  const jawabPakasir = (ubah = {}) =>
    detail.mockResolvedValueOnce({ transaction: { order_id: `INV-${orderId}`, amount: HARGA, status: 'completed', ...ubah } });

  beforeEach(() => void detail.mockReset());

  it('notifikasi palsu: Pakasir bilang belum dibayar, pesanan tetap pending', async () => {
    jawabPakasir({ status: 'pending' });
    expect((await webhook(kirim(isi()))).status).toBe(400);
    expect(await status()).toBe('pending');
  });

  it('Pakasir tidak bisa dihubungi: pesanan tetap pending', async () => {
    detail.mockRejectedValueOnce(new Error('timeout'));
    expect((await webhook(kirim(isi()))).status).toBe(502);
    expect(await status()).toBe('pending');
  });

  it('nominal tidak cocok ditolak tanpa menghubungi Pakasir', async () => {
    expect((await webhook(kirim(isi({ amount: 1 })))).status).toBe(400);
    expect(detail).not.toHaveBeenCalled();
    expect(await status()).toBe('pending');
  });

  it('jawaban Pakasir untuk pesanan atau nominal lain ditolak', async () => {
    jawabPakasir({ order_id: 'INV-999' });
    expect((await webhook(kirim(isi()))).status).toBe(400);
    jawabPakasir({ amount: 1 });
    expect((await webhook(kirim(isi()))).status).toBe(400);
    expect(await status()).toBe('pending');
  });

  it('order_id kosong ditolak', async () => {
    expect((await webhook(kirim(isi({ order_id: undefined })))).status).toBe(400);
  });

  it('pembayaran asli: pesanan menjadi lunas', async () => {
    jawabPakasir();
    expect((await webhook(kirim(isi()))).status).toBe(200);
    expect(detail).toHaveBeenCalledWith(`INV-${orderId}`, HARGA);
    expect(await status()).toBe('paid');
  });

  it.each(['processing', 'shipped', 'delivered', 'cancelled'])('notifikasi ulang tidak mengubah pesanan %s', async (s) => {
    await prisma.order.update({ where: { id: orderId }, data: { status: s } });
    jawabPakasir();
    expect((await webhook(kirim(isi()))).status).toBe(200);
    expect(await status()).toBe(s);
  });

  async function buatExpired() {
    await prisma.order.update({ where: { id: orderId }, data: { expiredAt: new Date(0) } });
    await new OrderService().checkExpiredOrders();
    expect(await stok()).toBe(1);
  }

  it('telat bayar setelah expired: menjadi lunas dan stok dipotong lagi', async () => {
    await buatExpired();
    jawabPakasir();
    expect((await webhook(kirim(isi()))).status).toBe(200);
    expect(await status()).toBe('paid');
    expect(await stok()).toBe(0);
  });

  it('telat bayar dan stok sudah habis: tetap lunas, stok tidak minus', async () => {
    await buatExpired();
    await prisma.productVariant.update({ where: { id: variantId }, data: { stockOnline: 0, stockOffline: 0 } });
    jawabPakasir();
    expect((await webhook(kirim(isi()))).status).toBe(200);
    expect(await status()).toBe('paid');
    expect(await stok()).toBe(0);
  });
});
