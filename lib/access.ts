import { NextRequest, NextResponse } from 'next/server';
import { verifyToken } from '@/lib/auth';
import { prisma } from '@/lib/db';

export const ADMIN = ['admin'];
export const STAFF = ['admin', 'kasir'];

/**
 * Mengambil pengguna yang sedang login dari token di header Authorization.
 * Role dan status aktif dibaca dari database, bukan dari token, supaya akun yang dinonaktifkan atau
 * dihapus langsung kehilangan akses tanpa menunggu tokennya kedaluwarsa.
 */
export async function getActiveUser(request: NextRequest) {
  const token = request.headers.get('Authorization')?.replace('Bearer ', '');
  const payload = token ? verifyToken(token) : null;
  if (!payload) return null;

  const user = await prisma.user.findUnique({
    where: { id: payload.userId },
    select: { id: true, role: true, isActive: true },
  });
  return user?.isActive ? user : null;
}

export function unauthorized() {
  return NextResponse.json({ error: 'Sesi habis atau belum login. Silakan login ulang.' }, { status: 401 });
}

export function forbidden() {
  return NextResponse.json({ error: 'Akses ditolak.' }, { status: 403 });
}

/** Mengembalikan response penolakan jika pengguna tidak memiliki salah satu role, atau null jika diizinkan. */
export async function denyUnless(request: NextRequest, roles: string[]): Promise<NextResponse | null> {
  const user = await getActiveUser(request);
  if (!user) return unauthorized();
  return roles.includes(user.role) ? null : forbidden();
}
