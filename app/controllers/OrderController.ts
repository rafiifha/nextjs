import { NextRequest, NextResponse } from 'next/server';
import { OrderService } from '../services/OrderService';
import { forbidden, getActiveUser, STAFF, unauthorized } from '@/lib/access';

/**
 * Controller untuk mengelola pesanan (order).
 * Menangani pembuatan pesanan, pengambilan riwayat pesanan (baik customer maupun admin),
 * update status pesanan, pengecekan pesanan kadaluarsa, dan pengiriman e-receipt.
 */
export class OrderController {
  private orderService: OrderService;

  /**
   * Menghubungkan controller dengan OrderService yang berisi logika bisnis transaksi.
   */
  constructor() {
    this.orderService = new OrderService();
  }

  /**
   * Mengambil data daftar pesanan dengan filter dan paginasi.
   * HTTP GET /api/pesanan
   */
  async getOrders(request: NextRequest) {
    try {
      // 1. Mengidentifikasi pengguna. Tanpa login, data pesanan tidak boleh terlihat sama sekali.
      const user = await getActiveUser(request);
      if (!user) return unauthorized();

      // 2. Secara otomatis memproses pembatalan pesanan yang telah kadaluarsa (belum dibayar) sebelum mengambil data pesanan terbaru
      await this.orderService.checkExpiredOrders();

      // 3. Membaca parameter query URL (page, limit, search, status)
      const { searchParams } = new URL(request.url);
      const pageParam = searchParams.get('page');
      const limitParam = searchParams.get('limit');

      // 4. Logika pemisahan hak akses:
      // Selain admin dan kasir, kembalikan riwayat pesanan miliknya sendiri
      if (!STAFF.includes(user.role)) {
        if (pageParam) {
          // Mengambil pesanan berpaginasi untuk customer
          const page = Math.max(1, parseInt(pageParam) || 1);
          const limit = Math.max(1, Math.min(100, parseInt(limitParam || '10') || 10));
          const result = await this.orderService.getOrdersByCustomerPaginated(user.id, page, limit);
          return NextResponse.json({
            data: result.data,
            total: result.total,
            page,
            totalPages: Math.ceil(result.total / limit),
          });
        }
        // Mengambil seluruh pesanan milik customer tanpa paginasi (fallback/riwayat sederhana)
        const orders = await this.orderService.getOrdersByCustomer(user.id);
        return NextResponse.json(orders);
      }

      // Admin dan kasir: kembalikan semua data pesanan yang masuk di sistem
      const page = parseInt(searchParams.get('page') || '1');
      const limit = parseInt(searchParams.get('limit') || '10');
      const search = searchParams.get('search') || '';
      const status = searchParams.get('status') || '';

      const result = await this.orderService.getAllOrders({ page, limit, search, status });
      return NextResponse.json(result);
    } catch (error: any) {
      console.error('Get orders error:', error);
      return NextResponse.json(
        { 
          error: 'Gagal mengambil data pesanan',
          details: process.env.NODE_ENV === 'development' ? error.message : undefined
        },
        { status: 500 }
      );
    }
  }

  /**
   * Mengambil detail satu pesanan berdasarkan ID.
   * HTTP GET /api/pesanan/[id]
   */
  async getOrderById(request: NextRequest, { params }: { params: Promise<{ id: string }> | { id: string } }) {
    try {
      const user = await getActiveUser(request);
      if (!user) return unauthorized();

      // Membersihkan pesanan expired terlebih dahulu
      await this.orderService.checkExpiredOrders();
      const resolvedParams = params instanceof Promise ? await params : params;
      const id = parseInt(resolvedParams.id);
      
      if (isNaN(id)) {
        return NextResponse.json({ error: 'ID pesanan tidak valid' }, { status: 400 });
      }

      // Memanggil service untuk mengambil data pesanan berdasarkan ID
      const order = await this.orderService.getOrderById(id);

      // ID pesanan berurutan dan mudah ditebak, jadi pelanggan hanya boleh melihat pesanannya sendiri
      if (!STAFF.includes(user.role) && order.userId !== user.id) return forbidden();

      return NextResponse.json(order);
    } catch (error: any) {
      console.error('Get order error:', error);
      if (error.message === 'Pesanan tidak ditemukan') {
        return NextResponse.json({ error: error.message }, { status: 404 });
      }
      return NextResponse.json({ error: 'Gagal mengambil data pesanan' }, { status: 500 });
    }
  }

  /**
   * Membuat transaksi pesanan baru (Checkout Online) dari sisi Customer.
   * HTTP POST /api/pesanan
   */
  async createOrder(request: NextRequest) {
    try {
      const body = await request.json();
      
      // Pemilik pesanan selalu diambil dari token, bukan dari body yang bisa diisi ID orang lain
      const user = await getActiveUser(request);
      if (!user) return unauthorized();
      body.userId = user.id;
      
      // Memanggil service untuk memproses pembuatan pesanan baru
      const order = await this.orderService.createOrder(body);
      return NextResponse.json(order, { status: 201 });
    } catch (error: any) {
      console.error('Create order error:', error);
      
      if (
        error.message === 'Data pelanggan dan items harus diisi' || 
        error.message === 'Pesanan antar wajib menggunakan pembayaran non-tunai' ||
        error.message === 'Jumlah barang tidak valid' ||
        error.message === 'Harga produk belum tersedia' ||
        error.message === 'Koordinat tidak valid' ||
        error.message === 'Lokasi di luar jangkauan pengiriman (maksimal 10 km)' ||
        error.message === 'Pemesanan dengan pembayaran tunai tidak dapat dilakukan karena batas waktu bayar melewati jam tutup toko (18:00)'
      ) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }
      
      if (error.message === 'Produk tidak ditemukan') {
        return NextResponse.json({ error: error.message }, { status: 404 });
      }
      
      // Menangani error stok online tidak mencukupi
      if (error.message === 'Stok tidak mencukupi') {
        return NextResponse.json({ error: error.message, details: error.details }, { status: 400 });
      }

      // Menangani kegagalan saat menghubungi server pembayaran pihak ketiga (Pakasir)
      if (error.message === 'Gagal membuat transaksi pembayaran') {
        return NextResponse.json({ error: error.message }, { status: 502 });
      }
      
      return NextResponse.json(
        { 
          error: 'Gagal membuat pesanan',
          details: process.env.NODE_ENV === 'development' ? error.message : undefined
        },
        { status: 500 }
      );
    }
  }

  /**
   * Mengupdate data/status pesanan (oleh Admin).
   * HTTP PUT /api/pesanan/[id]
   */
  async updateOrder(request: NextRequest, { params }: { params: Promise<{ id: string }> | { id: string } }) {
    try {
      const resolvedParams = params instanceof Promise ? await params : params;
      const id = parseInt(resolvedParams.id);
      const body = await request.json();
      
      if (isNaN(id)) {
        return NextResponse.json({ success: false, error: 'ID pesanan tidak valid' }, { status: 400 });
      }

      // Memanggil service untuk memperbarui pesanan (status, kurir, dll.)
      const order = await this.orderService.updateOrder(id, body);
      return NextResponse.json({ success: true, data: order });
    } catch (error: any) {
      console.error('Update order error:', error);
      
      if (error.message === 'Pesanan tidak ditemukan') {
        return NextResponse.json({ success: false, error: error.message }, { status: 404 });
      }
      
      // Menangani batasan alur kerja status logistik/offline order
      if (['Pesanan offline yang sudah selesai tidak dapat diubah statusnya.', 'Kurir wajib dipilih sebelum kirim pesanan', 'Kurir tidak valid atau tidak aktif'].includes(error.message)) {
        return NextResponse.json({ success: false, error: error.message }, { status: 400 });
      }
      
      return NextResponse.json(
        { 
          success: false,
          error: 'Gagal mengupdate pesanan',
          details: process.env.NODE_ENV === 'development' ? error.message : undefined
        },
        { status: 500 }
      );
    }
  }

  /**
   * Menjalankan pembersihan pesanan expired secara manual.
   * HTTP POST /api/pesanan/check-expired
   */
  async checkExpiredOrders() {
    try {
      const expiredOrders = await this.orderService.checkExpiredOrders();
      return NextResponse.json({
        message: `Cancelled ${expiredOrders.length} expired orders`,
        expiredOrders: expiredOrders.map(o => o.id),
      });
    } catch (error: any) {
      console.error('Check expired orders error:', error);
      return NextResponse.json(
        { error: 'Gagal memproses expired orders', details: process.env.NODE_ENV === 'development' ? error.message : undefined },
        { status: 500 }
      );
    }
  }

  /**
   * Mengambil data pesanan yang expired untuk keperluan pengujian.
   * HTTP GET /api/pesanan/expired-test
   */
  async getExpiredOrdersForTest() {
    try {
      const expiredOrders = await this.orderService.getExpiredOrdersForTest();
      return NextResponse.json({
        expiredCount: expiredOrders.length,
        expiredOrders,
      });
    } catch (error: any) {
      console.error('Get expired orders error:', error);
      return NextResponse.json(
        { error: 'Gagal mengambil expired orders' },
        { status: 500 }
      );
    }
  }

  /**
   * Mengirim ulang struk pembelian (E-receipt) via WhatsApp.
   * HTTP POST /api/pesanan/send-receipt
   */
  async sendReceipt(request: NextRequest) {
    try {
      const body = await request.json();
      const { orderId } = body;

      if (!orderId) {
        return NextResponse.json({ error: 'Order ID harus diisi' }, { status: 400 });
      }

      // Memanggil fungsi pengiriman e-receipt di OrderService
      await this.orderService.sendReceipt(orderId);
      return NextResponse.json({ message: 'E-receipt berhasil dikirim' });
    } catch (error: any) {
      console.error('Send receipt error:', error);
      if (error.message === 'Pesanan tidak ditemukan') {
        return NextResponse.json({ error: error.message }, { status: 404 });
      }
      return NextResponse.json({ error: 'Gagal mengirim e-receipt' }, { status: 500 });
    }
  }

  /**
   * Mengambil data tingkat kepadatan toko saat ini.
   * HTTP GET /api/pesanan/kepadatan
   */
  async getStoreDensity() {
    try {
      const density = await this.orderService.getStoreDensity();
      return NextResponse.json(density);
    } catch (error: any) {
      console.error('Get store density error:', error);
      return NextResponse.json(
        { error: 'Gagal mengambil data kepadatan toko' },
        { status: 500 }
      );
    }
  }
}

