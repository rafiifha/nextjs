import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { pakasirService } from '@/services/pakasirService';
import { verifyToken } from '@/lib/auth';
import { reserveStock, restoreStock } from '@/lib/stock';

// Endpoint to create a new Pakasir transaction for expired/pending digital payments
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const orderId = parseInt(id);

    if (isNaN(orderId)) {
      return NextResponse.json(
        { error: 'ID pesanan tidak valid' },
        { status: 400 }
      );
    }

    // Verify auth
    const authHeader = request.headers.get('Authorization');
    const token = authHeader?.replace('Bearer ', '');
    if (!token) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401 }
      );
    }

    const userPayload = verifyToken(token);
    if (!userPayload) {
      return NextResponse.json(
        { error: 'Token tidak valid' },
        { status: 401 }
      );
    }

    // Get order
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: {
        items: {
          include: {
            product: {
              include: { variants: true }
            },
            variant: true,
          },
        },
      },
    });

    if (!order) {
      return NextResponse.json(
        { error: 'Pesanan tidak ditemukan' },
        { status: 404 }
      );
    }

    // Verify ownership (non-admin only sees own orders)
    if (userPayload.role !== 'admin' && order.userId !== userPayload.userId) {
      return NextResponse.json(
        { error: 'Anda tidak memiliki akses ke pesanan ini' },
        { status: 403 }
      );
    }

    // Only allow retry for pending or expired orders with digital payment
    if (order.status !== 'pending' && order.status !== 'expired') {
      return NextResponse.json(
        { error: 'Hanya pesanan pending atau expired yang dapat diulang pembayarannya' },
        { status: 400 }
      );
    }

    if (!order.paymentMethod || order.paymentMethod === 'tunai') {
      return NextResponse.json(
        { error: 'Hanya pesanan dengan pembayaran digital yang dapat diulang' },
        { status: 400 }
      );
    }

    const expiredAt = new Date();
    expiredAt.setMinutes(expiredAt.getMinutes() + 15);

    // Stok pesanan expired sudah dikembalikan, jadi harus dipotong lagi sebelum tagihan baru dibuat.
    // Pesanan pending masih memegang stoknya, jadi tidak perlu dicek ulang.
    const wasExpired = order.status === 'expired';
    if (wasExpired) {
      const claimed = await prisma.$transaction(async (tx) => {
        const { count } = await tx.order.updateMany({
          where: { id: orderId, status: 'expired' },
          data: { status: 'pending', expiredAt },
        });
        if (count === 1) await reserveStock(tx, order.items);
        return count === 1;
      });

      if (!claimed) {
        return NextResponse.json(
          { error: 'Pesanan sedang diproses, silakan muat ulang halaman' },
          { status: 409 }
        );
      }
    }

    // Try to cancel old Pakasir transaction first (ignore errors)
    try {
      await pakasirService.cancelTransaction({
        order_id: `INV-${order.id}`,
        amount: order.totalHarga,
      });
    } catch (cancelErr) {
      console.log(`ℹ️ Could not cancel old transaction for order ${order.id}:`, cancelErr);
    }

    let updatedOrder;
    try {
      // Create new Pakasir transaction
      const pakasirRes = await pakasirService.createTransaction(order.paymentMethod, {
        order_id: `INV-${order.id}`,
        amount: order.totalHarga,
      });

      if (!pakasirRes?.payment?.payment_number) {
        throw new Error('Pakasir tidak mengembalikan payment number');
      }

      const { payment_number, fee, total_payment, amount } = pakasirRes.payment;
      const customerFee = (total_payment !== undefined && amount !== undefined) ? (total_payment - amount) : fee;

      // Syarat status 'pending' mencegah pesanan yang baru saja dibayar atau dibatalkan kembali menjadi pending
      updatedOrder = await prisma.order.update({
        where: { id: orderId, status: 'pending' },
        data: {
          paymentNumber: payment_number,
          paymentFee: customerFee,
          expiredAt,
        },
        include: {
          items: {
            include: { product: true },
          },
        },
      });
    } catch (paymentErr) {
      // Tagihan baru gagal dibuat: kembalikan pesanan ke 'expired' dan lepaskan lagi stoknya
      if (wasExpired) {
        await prisma.$transaction(async (tx) => {
          const { count } = await tx.order.updateMany({
            where: { id: orderId, status: 'pending' },
            data: { status: 'expired' },
          });
          if (count === 1) await restoreStock(tx, order.items);
        });
      }
      console.error('❌ Retry payment gateway error:', paymentErr);
      return NextResponse.json(
        { error: 'Gagal membuat transaksi pembayaran baru' },
        { status: 502 }
      );
    }

    console.log(`✅ Retry payment for order ${orderId}: new payment_number=${updatedOrder.paymentNumber}`);

    return NextResponse.json({
      message: 'Transaksi pembayaran baru berhasil dibuat',
      order: updatedOrder,
    });
  } catch (error: any) {
    if (error.message === 'Stok tidak mencukupi') {
      return NextResponse.json({ error: error.message, details: error.details }, { status: 400 });
    }

    console.error('❌ Retry payment error:', error);
    return NextResponse.json(
      {
        error: 'Gagal membuat ulang pembayaran',
        details: process.env.NODE_ENV === 'development' ? error.message : undefined,
      },
      { status: 500 }
    );
  }
}
