import jwt from 'jsonwebtoken';
import { env } from './env';

export interface JWTPayload {
  userId: number;
  email?: string;
  phone?: string;
  role: string;
}

// Berhenti dengan error yang jelas jika kunci belum diatur, daripada diam-diam memakai kunci yang lemah.
function getJwtSecret(): string {
  if (!env.JWT_SECRET || env.JWT_SECRET.length < 32) {
    throw new Error('JWT_SECRET wajib diatur di environment, minimal 32 karakter');
  }
  return env.JWT_SECRET;
}

export function verifyToken(token: string): JWTPayload | null {
  const secret = getJwtSecret();
  try {
    const decoded = jwt.verify(token, secret) as JWTPayload;
    return decoded;
  } catch (error) {
    return null;
  }
}

export function generateToken(payload: JWTPayload): string {
  // Admin dan kasir bekerja satu shift penuh, jadi sesinya lebih panjang daripada pelanggan
  const isStaff = payload.role === 'admin' || payload.role === 'kasir';
  return jwt.sign(payload, getJwtSecret(), { expiresIn: isStaff ? '12h' : '1h' });
}

