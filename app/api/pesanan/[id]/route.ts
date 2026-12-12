import { NextRequest } from 'next/server';
import { OrderController } from '@/app/controllers/OrderController';
import { denyUnless, STAFF } from '@/lib/access';

const orderController = new OrderController();

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  return orderController.getOrderById(request, context);
}

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const denied = await denyUnless(request, STAFF);
  if (denied) return denied;

  return orderController.updateOrder(request, context);
}
