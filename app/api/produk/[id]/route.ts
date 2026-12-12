import { NextRequest } from 'next/server';
import { ADMIN, denyUnless } from '@/lib/access';
import { ProductController } from '@/app/controllers/ProductController';

const productController = new ProductController();

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> | { id: string } }
) {
  return productController.getProductById(request, context);
}

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ id: string }> | { id: string } }
) {
  const denied = await denyUnless(request, ADMIN);
  if (denied) return denied;

  return productController.updateProduct(request, context);
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> | { id: string } }
) {
  const denied = await denyUnless(request, ADMIN);
  if (denied) return denied;

  return productController.deleteProduct(request, context);
}
