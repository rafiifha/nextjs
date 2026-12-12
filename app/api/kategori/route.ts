import { NextRequest } from 'next/server';
import { ADMIN, denyUnless } from '@/lib/access';
import { CategoryController } from '@/app/controllers/CategoryController';

const categoryController = new CategoryController();

export async function GET() {
  return categoryController.getCategories();
}

export async function POST(request: NextRequest) {
  const denied = await denyUnless(request, ADMIN);
  if (denied) return denied;

  return categoryController.createCategory(request);
}
