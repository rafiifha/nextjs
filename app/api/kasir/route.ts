import { NextRequest } from 'next/server';
import { CashierController } from '@/app/controllers/CashierController';
import { denyUnless, STAFF } from '@/lib/access';

const cashierController = new CashierController();

// API khusus untuk transaksi kasir (offline)
export async function POST(request: NextRequest) {
  const denied = await denyUnless(request, STAFF);
  if (denied) return denied;

  return cashierController.createOfflineOrder(request);
}


