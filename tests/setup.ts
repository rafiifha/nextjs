import { vi } from 'vitest';
import { TEST_DATABASE_URL } from './test-db';

process.env.DATABASE_URL = TEST_DATABASE_URL;
process.env.JWT_SECRET = 'kunci-khusus-tes-minimal-32-karakter-ya';
process.env.PAKASIR_PROJECT = 'toko-tes';

// Layanan luar dipalsukan: tes tidak mengirim email, notifikasi, atau transaksi sungguhan.
vi.mock('@/services/pusherService', () => ({ triggerOrderEvent: vi.fn(async () => {}) }));
vi.mock('@/services/emailService', () => ({
  sendOrderNotificationEmail: vi.fn(async () => {}),
  sendCourierDeliveryEmail: vi.fn(async () => {}),
  sendCustomerShippingEmail: vi.fn(async () => {}),
  sendReceiptEmail: vi.fn(async () => {}),
  sendOtpEmail: vi.fn(async () => {}),
}));
vi.mock('@/services/pakasirService', () => ({
  pakasirService: {
    createTransaction: vi.fn(async (_method: string, data: { amount: number }) => ({
      payment: { payment_number: 'QRIS-TES', fee: 0, amount: data.amount, total_payment: data.amount },
    })),
    cancelTransaction: vi.fn(async () => ({})),
    getTransactionDetail: vi.fn(),
  },
}));
