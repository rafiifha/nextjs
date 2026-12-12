import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import jwt from 'jsonwebtoken';

const KUNCI = 'kunci-khusus-tes-minimal-32-karakter-ya';

async function muatAuth(secret: string | undefined) {
  vi.resetModules();
  vi.stubEnv('JWT_SECRET', secret);
  return import('@/lib/auth');
}

describe('kunci JWT', () => {
  beforeEach(() => void vi.resetModules());
  afterEach(() => void vi.unstubAllEnvs());

  it.each([undefined, '', 'pendek'])('JWT_SECRET %s: token tidak dibuat maupun diterima', async (secret) => {
    const auth = await muatAuth(secret);
    expect(() => auth.generateToken({ userId: 1, role: 'admin' })).toThrow('JWT_SECRET');
    expect(() => auth.verifyToken('apa-saja')).toThrow('JWT_SECRET');
  });

  it('token yang ditandatangani kunci lain ditolak', async () => {
    const auth = await muatAuth(KUNCI);
    const palsu = jwt.sign({ userId: 1, role: 'admin' }, 'kunci-milik-penyerang-yang-cukup-panjang');
    expect(auth.verifyToken(palsu)).toBeNull();
  });

  it('token asli diterima', async () => {
    const auth = await muatAuth(KUNCI);
    expect(auth.verifyToken(auth.generateToken({ userId: 7, role: 'kasir' }))).toMatchObject({ userId: 7, role: 'kasir' });
  });
});
