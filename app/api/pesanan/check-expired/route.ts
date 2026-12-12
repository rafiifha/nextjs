import { NextRequest } from 'next/server';
import { denyUnless, STAFF } from '@/lib/access';
import { OrderController } from '@/app/controllers/OrderController';

const orderController = new OrderController();

// Endpoint to check and cancel expired orders
// This should be called periodically (e.g., via cron job or scheduled task)
export async function POST(request: NextRequest) {
  return orderController.checkExpiredOrders();
}

// GET endpoint for manual check (for testing)
export async function GET(request: NextRequest) {
  const denied = await denyUnless(request, STAFF);
  if (denied) return denied;

  return orderController.getExpiredOrdersForTest();
}
