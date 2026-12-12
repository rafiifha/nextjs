import { NextRequest } from 'next/server';
import { ADMIN, denyUnless } from '@/lib/access';
import { ProductController } from '@/app/controllers/ProductController';

const productController = new ProductController();

export async function GET(request: NextRequest) {
  return productController.getProducts(request);
}

export async function POST(request: NextRequest) {
  const denied = await denyUnless(request, ADMIN);
  if (denied) return denied;

  return productController.createProduct(request);
}
