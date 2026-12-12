import { Prisma } from '@prisma/client';

export interface StockLine {
  variantId: number | null;
  quantity: number;
}

// Urutan kunci yang seragam (ID kecil dulu) mencegah dua transaksi saling menunggu (deadlock).
const sortedLines = (lines: StockLine[]) =>
  lines
    .filter((line): line is { variantId: number; quantity: number } => line.variantId !== null)
    .sort((a, b) => a.variantId - b.variantId);

/**
 * Mengurangi stok secara atomik. Pengecekan "stok cukup" dan pengurangannya terjadi dalam satu perintah
 * UPDATE ... WHERE stok >= jumlah, jadi dua checkout bersamaan tidak bisa sama-sama mengambil barang terakhir.
 *
 * Wajib dipanggil di dalam prisma.$transaction: jika satu barang kurang, error ini membatalkan semuanya.
 */
export async function reserveStock(tx: Prisma.TransactionClient, lines: StockLine[]) {
  for (const { variantId, quantity } of sortedLines(lines)) {
    const { count } = await tx.productVariant.updateMany({
      where: {
        id: variantId,
        OR: [
          { stockOffline: { gte: quantity } },
          { stockOffline: null, stockOnline: { gte: quantity } },
        ],
      },
      data: {
        stockOnline: { decrement: quantity },
        stockOffline: { decrement: quantity },
      },
    });

    if (count === 0) {
      const variant = await tx.productVariant.findUnique({
        where: { id: variantId },
        include: { product: true },
      });
      const available = variant?.stockOffline ?? variant?.stockOnline ?? 0;
      const error: any = new Error('Stok tidak mencukupi');
      error.details = [
        `${variant?.product.name ?? 'Produk'} (${variant?.priceType ?? '-'}): stok tersedia ${available}, diminta ${quantity}`,
      ];
      throw error;
    }
  }
}

/** Mengembalikan stok yang sebelumnya dipotong oleh reserveStock. */
export async function restoreStock(tx: Prisma.TransactionClient, lines: StockLine[]) {
  for (const { variantId, quantity } of sortedLines(lines)) {
    await tx.productVariant.updateMany({
      where: { id: variantId },
      data: {
        stockOnline: { increment: quantity },
        stockOffline: { increment: quantity },
      },
    });
  }
}
