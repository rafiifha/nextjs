import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import bcrypt from 'bcryptjs';
import { prisma } from '@/lib/db';
import { generateToken } from '@/lib/auth';
import { sendOtpEmail } from '@/services/emailService';
import { AuthService } from '@/app/services/AuthService';
import { PUT as ubahProfil } from '@/app/api/user/profil/route';
import { POST as kirimOtp } from '@/app/api/auth/otp/send/route';
import { POST as cekOtp } from '@/app/api/auth/otp/verify/route';
import { POST as lupaPassword } from '@/app/api/auth/lupa-password/route';
import { POST as login } from '@/app/api/auth/login/route';
import { GET as daftarPesanan, POST as buatPesanan } from '@/app/api/pesanan/route';
import { GET as detailPesanan } from '@/app/api/pesanan/[id]/route';
import { GET as pesananExpired } from '@/app/api/pesanan/check-expired/route';
import { POST as kirimStruk } from '@/app/api/pesanan/send-receipt/route';
import { POST as tambahProduk } from '@/app/api/produk/route';
import { PUT as ubahProduk, DELETE as hapusProduk } from '@/app/api/produk/[id]/route';
import { POST as tambahKategori } from '@/app/api/kategori/route';
import { GET as pengiriman } from '@/app/api/delivery/route';
import { GET as daftarKurir, POST as tambahKurir } from '@/app/api/delivery/couriers/route';
import { PUT as ubahKurir, DELETE as hapusKurir } from '@/app/api/delivery/couriers/[id]/route';
import { POST as upload } from '@/app/api/upload/route';

const ID = { admin: 1, kasir: 2, kurir: 3, customer: 4, lain: 5 };
type Akun = keyof typeof ID;
const ROLE = (a: Akun) => (a === 'lain' ? 'customer' : a);
let orderId: number;
let item: { productId: number; variantId: number; priceType: string; quantity: number };

function req(akun?: Akun, body?: unknown, header?: string) {
  const auth = header ?? (akun && `Bearer ${generateToken({ userId: ID[akun], role: ROLE(akun) })}`);
  return new NextRequest('http://localhost/api?page=1', {
    method: body === undefined ? 'GET' : 'POST',
    headers: auth ? { Authorization: auth } : {},
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
const params = (id: number) => ({ params: Promise.resolve({ id: String(id) }) });
const passwordCocok = async (akun: Akun, password: string) =>
  bcrypt.compare(password, (await prisma.user.findUniqueOrThrow({ where: { id: ID[akun] } })).password);

beforeEach(async () => {
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  vi.mocked(sendOtpEmail).mockClear();
  await prisma.$executeRawUnsafe(
    'TRUNCATE "OrderItem","Order","ProductVariant","Product","Category","OtpVerification","User" RESTART IDENTITY CASCADE'
  );
  const password = await bcrypt.hash('rahasia', 4);
  for (const [akun, id] of Object.entries(ID)) {
    await prisma.user.create({
      data: { id, name: akun, email: `${akun}@tes.id`, phone: `080${id}`, password, role: ROLE(akun as Akun) },
    });
  }
  const category = await prisma.category.create({ data: { name: 'Beras', priceTypes: ['kg'] } });
  const product = await prisma.product.create({
    data: {
      name: 'Beras',
      categoryId: category.id,
      variants: { create: { priceType: 'kg', price: 15_000, stockOnline: 9, stockOffline: 9 } },
    },
    include: { variants: true },
  });
  item = { productId: product.id, variantId: product.variants[0].id, priceType: 'kg', quantity: 1 };
  const order = await prisma.order.create({
    data: { customerName: 'Pelanggan', customerPhone: '0804', userId: ID.customer, totalHarga: 15_000, paymentMethod: 'qris' },
  });
  orderId = order.id;
});

afterAll(() => prisma.$disconnect());

describe('pengambilalihan akun', () => {
  const serangan = { id: ID.admin, name: 'admin', email: 'admin@tes.id', phone: '0801', password: 'dibajak' };

  it('token asal-asalan tidak bisa mengganti password admin', async () => {
    expect((await ubahProfil(req(undefined, serangan, 'Bearer asal'))).status).toBe(401);
    expect(await passwordCocok('admin', 'dibajak')).toBe(false);
  });

  it('customer yang login tidak bisa mengganti password admin lewat id di body', async () => {
    await ubahProfil(req('customer', { ...serangan, email: 'customer@tes.id', phone: '0804' }));
    expect(await passwordCocok('admin', 'dibajak')).toBe(false);
  });

  it('pengguna tetap bisa mengubah profil dan passwordnya sendiri', async () => {
    const isi = { name: 'Baru', email: 'customer@tes.id', phone: '0804', password: 'barulagi' };
    expect((await ubahProfil(req('customer', isi))).status).toBe(200);
    expect(await passwordCocok('customer', 'barulagi')).toBe(true);
  });

  it('OTP milik sendiri tidak bisa dipakai mereset password admin lewat filter database', async () => {
    const saya = 'lain@tes.id';
    expect((await kirimOtp(req(undefined, { phone: saya, type: 'forgot_password' }))).status).toBe(200);
    const { code } = await prisma.otpVerification.findFirstOrThrow({ where: { phone: saya } });
    expect((await cekOtp(req(undefined, { phone: saya, code, type: 'forgot_password' }))).status).toBe(200);

    const identifier = { in: ['admin@tes.id', saya] };
    expect((await lupaPassword(req(undefined, { identifier, newPassword: 'dibajak' }))).status).toBe(400);
    expect(await passwordCocok('admin', 'dibajak')).toBe(false);
  });

  it('OTP lupa password hanya dikirim ke email milik akun', async () => {
    await new AuthService().sendOtp('0801', 'forgot_password', 'penyerang@tes.id');
    expect(vi.mocked(sendOtpEmail).mock.calls[0][0]).toBe('admin@tes.id');
  });

  it('lupa password dengan OTP yang benar tetap berfungsi', async () => {
    const phone = '0804';
    await kirimOtp(req(undefined, { phone, type: 'forgot_password' }));
    const { code } = await prisma.otpVerification.findFirstOrThrow({ where: { phone } });
    await cekOtp(req(undefined, { phone, code, type: 'forgot_password' }));
    expect((await lupaPassword(req(undefined, { identifier: phone, newPassword: 'barulagi' }))).status).toBe(200);
    expect((await login(req(undefined, { phone, password: 'barulagi' }))).status).toBe(200);
  });
});

describe('data pesanan', () => {
  it('tanpa login tidak ada data pesanan yang terlihat', async () => {
    expect((await daftarPesanan(req())).status).toBe(401);
    expect((await detailPesanan(req(), params(orderId))).status).toBe(401);
    expect((await pesananExpired(req())).status).toBe(401);
    expect((await pengiriman(req())).status).toBe(401);
    expect((await daftarKurir(req())).status).toBe(401);
  });

  it('customer hanya melihat pesanannya sendiri', async () => {
    expect((await detailPesanan(req('customer'), params(orderId))).status).toBe(200);
    expect((await detailPesanan(req('lain'), params(orderId))).status).toBe(403);
    expect((await (await daftarPesanan(req('customer'))).json()).total).toBe(1);
    expect((await (await daftarPesanan(req('lain'))).json()).total).toBe(0);
  });

  it.each(['admin', 'kasir'] as const)('%s melihat semua pesanan', async (akun) => {
    expect((await detailPesanan(req(akun), params(orderId))).status).toBe(200);
    const data = await (await daftarPesanan(req(akun))).json();
    expect(data.orders).toHaveLength(1);
  });

  it('checkout butuh login dan tidak bisa mengatasnamakan orang lain', async () => {
    const isi = { customerName: 'X', customerPhone: '1', paymentMethod: 'qris', deliveryMethod: 'pickup', items: [item], userId: ID.admin };
    expect((await buatPesanan(req(undefined, isi))).status).toBe(401);
    const res = await buatPesanan(req('customer', isi));
    expect(res.status).toBe(201);
    expect((await res.json()).userId).toBe(ID.customer);
  });

  it('kasir yang dinonaktifkan langsung kehilangan akses walau tokennya masih berlaku', async () => {
    const lama = req('kasir');
    await prisma.user.update({ where: { id: ID.kasir }, data: { isActive: false } });
    expect((await daftarPesanan(lama)).status).toBe(401);
  });
});

describe('kelola toko', () => {
  const khususAdmin = [
    ['tambah produk', (a?: Akun) => tambahProduk(req(a, {}))],
    ['ubah produk', (a?: Akun) => ubahProduk(req(a, {}), params(item.productId))],
    ['hapus produk', (a?: Akun) => hapusProduk(req(a, {}), params(item.productId))],
    ['tambah kategori', (a?: Akun) => tambahKategori(req(a, {}))],
    ['tambah kurir', (a?: Akun) => tambahKurir(req(a, {}))],
    ['ubah kurir', (a?: Akun) => ubahKurir(req(a, { isActive: false }), params(ID.kurir))],
    ['nonaktifkan kurir', (a?: Akun) => hapusKurir(req(a, {}), params(ID.kurir))],
  ] as const;

  it.each(khususAdmin)('%s: hanya admin', async (_nama, panggil) => {
    expect((await panggil()).status).toBe(401);
    expect((await panggil('customer')).status).toBe(403);
    expect((await panggil('kasir')).status).toBe(403);
    expect([401, 403]).not.toContain((await panggil('admin')).status);
  });

  it('kirim struk: hanya admin dan kasir', async () => {
    expect((await kirimStruk(req(undefined, { orderId }))).status).toBe(401);
    expect((await kirimStruk(req('customer', { orderId }))).status).toBe(403);
    expect((await kirimStruk(req('kasir', { orderId }))).status).toBe(200);
  });

  it('upload: hanya admin dan kurir, dan nama folder tidak bisa keluar dari tempatnya', async () => {
    const kirim = (akun: Akun | undefined, folder: string) => {
      const body = new FormData();
      body.append('file', new File(['x'], 'a.txt', { type: 'text/plain' }));
      body.append('folder', folder);
      const headers: Record<string, string> = akun
        ? { Authorization: `Bearer ${generateToken({ userId: ID[akun], role: ROLE(akun) })}` }
        : {};
      return upload(new NextRequest('http://localhost/api', { method: 'POST', body, headers }));
    };
    expect((await kirim(undefined, 'produk')).status).toBe(401);
    expect((await kirim('customer', 'produk')).status).toBe(403);
    const res = await kirim('kurir', '../../app');
    expect([res.status, (await res.json()).error]).toEqual([400, 'Nama folder tidak valid']);
    // File teks ditolak pengecekan berikutnya, artinya folder dan login sudah lolos
    expect((await (await kirim('kurir', 'proof-of-delivery')).json()).error).toBe('File harus berupa gambar');
  });
});
