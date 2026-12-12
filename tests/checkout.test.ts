import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { generateToken } from '@/lib/auth';
import { pakasirService } from '@/services/pakasirService';
import { OrderService } from '@/app/services/OrderService';
import { CashierService } from '@/app/services/CashierService';
import { POST as retryPayment } from '@/app/api/pesanan/[id]/retry-payment/route';

const orders = new OrderService();
const cashier = new CashierService();
const HARGA = 15_000;

async function buatProduk(stok: number) {
  const category = await prisma.category.create({ data: { name: 'Beras', priceTypes: ['kg'] } });
  const product = await prisma.product.create({
    data: {
      name: 'Beras',
      categoryId: category.id,
      variants: { create: { priceType: 'kg', price: HARGA, stockOnline: stok, stockOffline: stok } },
    },
    include: { variants: true },
  });
  return { productId: product.id, variantId: product.variants[0].id };
}

type Produk = { productId: number; variantId: number };

function pesanan(p: Produk, ubah: Record<string, unknown> = {}, item: Record<string, unknown> = {}) {
  return {
    customerName: 'Pembeli',
    customerPhone: '0800000000',
    paymentMethod: 'qris',
    deliveryMethod: 'pickup',
    items: [{ ...p, priceType: 'kg', quantity: 1, price: HARGA, ...item }],
    ...ubah,
  };
}

async function stok(variantId: number) {
  const v = await prisma.productVariant.findUniqueOrThrow({ where: { id: variantId } });
  return { online: v.stockOnline, offline: v.stockOffline };
}

const hitung = (hasil: PromiseSettledResult<unknown>[]) => hasil.filter((h) => h.status === 'fulfilled').length;

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await prisma.$executeRawUnsafe(
    'TRUNCATE "OrderItem","Order","ProductVariant","Product","Category","OtpVerification","User" RESTART IDENTITY CASCADE'
  );
});

afterAll(() => prisma.$disconnect());

describe('race condition stok', () => {
  it('2 pembeli checkout bersamaan saat stok tinggal 1: hanya 1 yang berhasil (20 percobaan)', async () => {
    const p = await buatProduk(1);
    for (let i = 1; i <= 20; i++) {
      await prisma.productVariant.update({ where: { id: p.variantId }, data: { stockOnline: 1, stockOffline: 1 } });
      const hasil = await Promise.allSettled([orders.createOrder(pesanan(p)), orders.createOrder(pesanan(p))]);

      expect(hitung(hasil)).toBe(1);
      const gagal = hasil.find((h) => h.status === 'rejected') as PromiseRejectedResult;
      expect(gagal.reason.message).toBe('Stok tidak mencukupi');
      expect(await stok(p.variantId)).toEqual({ online: 0, offline: 0 });
      expect(await prisma.order.count()).toBe(i);
    }
  });

  it('10 pembeli berebut stok 3: tepat 3 yang berhasil', async () => {
    const p = await buatProduk(3);
    const hasil = await Promise.allSettled(Array.from({ length: 10 }, () => orders.createOrder(pesanan(p))));

    expect(hitung(hasil)).toBe(3);
    expect(await stok(p.variantId)).toEqual({ online: 0, offline: 0 });
  });

  it('kasir dan pembeli online berebut stok terakhir: hanya 1 yang berhasil', async () => {
    const p = await buatProduk(1);
    const hasil = await Promise.allSettled([
      orders.createOrder(pesanan(p)),
      cashier.createOfflineOrder(pesanan(p, { paymentMethod: 'tunai', cashReceived: 20_000 })),
    ]);

    expect(hitung(hasil)).toBe(1);
    expect(await stok(p.variantId)).toEqual({ online: 0, offline: 0 });
  });

  it('satu barang kurang membatalkan seluruh pesanan, termasuk stok barang lainnya', async () => {
    const p = await buatProduk(5);
    const lain = await prisma.productVariant.create({
      data: { productId: p.productId, priceType: 'bal', price: 100_000, stockOnline: 1, stockOffline: 1 },
    });
    const data = pesanan(p);
    // Dua baris untuk varian yang sama: masing-masing lolos pengecekan awal, tapi totalnya melebihi stok.
    const bal = { productId: p.productId, variantId: lain.id, priceType: 'bal', quantity: 1, price: 100_000 };
    data.items.push(bal, bal);

    await expect(orders.createOrder(data)).rejects.toThrow('Stok tidak mencukupi');
    expect(await stok(p.variantId)).toEqual({ online: 5, offline: 5 });
    expect(await stok(lain.id)).toEqual({ online: 1, offline: 1 });
    expect(await prisma.order.count()).toBe(0);
  });

  it('pembayaran gagal dibuat: stok kembali dan pesanan dihapus', async () => {
    const p = await buatProduk(2);
    vi.mocked(pakasirService.createTransaction).mockRejectedValueOnce(new Error('Pakasir mati'));

    await expect(orders.createOrder(pesanan(p))).rejects.toThrow('Gagal membuat transaksi pembayaran');
    expect(await stok(p.variantId)).toEqual({ online: 2, offline: 2 });
    expect(await prisma.order.count()).toBe(0);
  });

  it('pengecekan expired yang jalan bersamaan hanya mengembalikan stok sekali', async () => {
    const p = await buatProduk(1);
    const order = await orders.createOrder(pesanan(p));
    await prisma.order.update({ where: { id: order.id }, data: { expiredAt: new Date(Date.now() - 1000) } });

    await Promise.all(Array.from({ length: 5 }, () => orders.checkExpiredOrders()));
    expect(await stok(p.variantId)).toEqual({ online: 1, offline: 1 });
  });

  it('pembatalan ganda hanya mengembalikan stok sekali', async () => {
    const p = await buatProduk(1);
    const order = await orders.createOrder(pesanan(p));

    await Promise.all(Array.from({ length: 5 }, () => orders.updateOrder(order.id, { status: 'cancelled' })));
    expect(await stok(p.variantId)).toEqual({ online: 1, offline: 1 });
  });
});

describe('bayar ulang', () => {
  async function bayarUlang(orderId: number, userId: number) {
    const token = generateToken({ userId, role: 'customer' });
    const request = new NextRequest('http://localhost/api', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    return retryPayment(request, { params: Promise.resolve({ id: String(orderId) }) });
  }

  async function duaPesananExpired(p: Produk) {
    const user = await prisma.user.create({ data: { name: 'Pembeli', password: 'x', role: 'customer' } });
    const ids: number[] = [];
    for (let i = 0; i < 2; i++) {
      const order = await orders.createOrder(pesanan(p, { userId: user.id }));
      await prisma.order.update({ where: { id: order.id }, data: { expiredAt: new Date(0) } });
      await orders.checkExpiredOrders();
      ids.push(order.id);
    }
    return { user, ids };
  }

  it('2 pesanan expired dibayar ulang bersamaan saat stok 1: hanya 1 yang berhasil', async () => {
    const p = await buatProduk(1);
    const { user, ids } = await duaPesananExpired(p);

    const status = (await Promise.all(ids.map((id) => bayarUlang(id, user.id)))).map((r) => r.status).sort();
    expect(status).toEqual([200, 400]);
    expect(await stok(p.variantId)).toEqual({ online: 0, offline: 0 });
  });

  it('Pakasir gagal saat bayar ulang: pesanan kembali expired dan stok kembali', async () => {
    const p = await buatProduk(1);
    const { user, ids } = await duaPesananExpired(p);
    vi.mocked(pakasirService.createTransaction).mockRejectedValueOnce(new Error('Pakasir mati'));

    expect((await bayarUlang(ids[0], user.id)).status).toBe(502);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: ids[0] } })).status).toBe('expired');
    expect(await stok(p.variantId)).toEqual({ online: 1, offline: 1 });
  });

  it('pesanan pending yang memegang stok terakhir tetap bisa dibayar ulang', async () => {
    const p = await buatProduk(1);
    const user = await prisma.user.create({ data: { name: 'Pembeli', password: 'x', role: 'customer' } });
    const order = await orders.createOrder(pesanan(p, { userId: user.id }));

    expect((await bayarUlang(order.id, user.id)).status).toBe(200);
    expect(await stok(p.variantId)).toEqual({ online: 0, offline: 0 });
  });
});

describe('harga dan ongkir dihitung server', () => {
  const dekatToko = { shippingLat: -6.9868, shippingLng: 107.8275, shippingAddress: 'Dekat toko' };

  it('harga dari browser diabaikan', async () => {
    const p = await buatProduk(5);
    const order = await orders.createOrder(pesanan(p, {}, { price: 1, quantity: 2 }));
    expect(order.totalHarga).toBe(HARGA * 2);
    expect(order.items[0].price).toBe(HARGA);
  });

  it('harga dari browser juga diabaikan di kasir', async () => {
    const p = await buatProduk(5);
    const order = await cashier.createOfflineOrder(pesanan(p, { paymentMethod: 'tunai' }, { price: 1 }));
    expect(order.totalHarga).toBe(HARGA);
  });

  it('ongkir, jarak, dan zona dari browser diabaikan', async () => {
    const p = await buatProduk(5);
    const order = await orders.createOrder(
      pesanan(p, { ...dekatToko, deliveryMethod: 'delivery', shippingFee: 0, shippingZone: 9, shippingDistance: 99 })
    );
    expect(order.shippingFee).toBe(15_000);
    expect(order.shippingZone).toBe(1);
    expect(order.totalHarga).toBe(HARGA + 15_000);
  });

  it('alamat di luar 10 km atau tanpa koordinat ditolak', async () => {
    const p = await buatProduk(5);
    const jauh = { deliveryMethod: 'delivery', shippingLat: -6.2, shippingLng: 106.8, shippingFee: 15_000 };
    await expect(orders.createOrder(pesanan(p, jauh))).rejects.toThrow('di luar jangkauan');
    await expect(orders.createOrder(pesanan(p, { deliveryMethod: 'delivery' }))).rejects.toThrow('Koordinat tidak valid');
    expect(await stok(p.variantId)).toEqual({ online: 5, offline: 5 });
  });

  it.each([-1, 0, 1.5, 'abc'])('jumlah %s ditolak', async (quantity) => {
    const p = await buatProduk(5);
    await expect(orders.createOrder(pesanan(p, {}, { quantity }))).rejects.toThrow('Jumlah barang tidak valid');
    expect(await stok(p.variantId)).toEqual({ online: 5, offline: 5 });
  });
});
