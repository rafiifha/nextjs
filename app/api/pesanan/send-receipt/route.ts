import { NextRequest } from 'next/server';
import { denyUnless, STAFF } from '@/lib/access';
import { OrderController } from '@/app/controllers/OrderController';

const orderController = new OrderController();

export async function POST(request: NextRequest) {
  const denied = await denyUnless(request, STAFF);
  if (denied) return denied;

  return orderController.sendReceipt(request);
}
