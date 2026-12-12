import { NextRequest } from 'next/server';
import { denyUnless, STAFF } from '@/lib/access';
import { DeliveryController } from '@/app/controllers/DeliveryController';

const deliveryController = new DeliveryController();

export async function GET(request: NextRequest) {
  const denied = await denyUnless(request, STAFF);
  if (denied) return denied;

  return deliveryController.getDeliveryOrders();
}
