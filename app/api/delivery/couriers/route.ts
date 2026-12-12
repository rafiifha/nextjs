import { NextRequest } from 'next/server';
import { ADMIN, denyUnless, STAFF } from '@/lib/access';
import { DeliveryController } from '@/app/controllers/DeliveryController';
import { UserService } from '@/app/services/UserService';
import { NextResponse } from 'next/server';

const deliveryController = new DeliveryController();
const userService = new UserService();

export async function GET(request: NextRequest) {
  const denied = await denyUnless(request, STAFF);
  if (denied) return denied;

  const includeAll = request.nextUrl.searchParams.get('all') === 'true';
  return deliveryController.getCouriers(includeAll);
}

export async function POST(request: NextRequest) {
  const denied = await denyUnless(request, ADMIN);
  if (denied) return denied;

  try {
    const body = await request.json();
    const courier = await userService.createCourier(body);
    return NextResponse.json(courier, { status: 201 });
  } catch (error: any) {
    console.error('Create courier error:', error);
    if (error.message === 'Nama, nomor HP, dan password wajib diisi') {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    if (error?.code === 'P2002') {
      const target = error?.meta?.target;
      if (Array.isArray(target) && target.includes('email')) {
        return NextResponse.json({ error: 'Email kurir sudah terdaftar' }, { status: 409 });
      }
      return NextResponse.json({ error: 'Nomor HP atau email kurir sudah terdaftar' }, { status: 409 });
    }
    return NextResponse.json({ error: 'Gagal menambah kurir' }, { status: 500 });
  }
}
