// Database khusus tes. Sengaja ditulis tetap di sini dan TIDAK membaca .env,
// supaya tes tidak pernah menyentuh database asli.
export const TEST_DB_PORT = 54329;
export const TEST_DB_NAME = 'tokonaning_test';
export const TEST_DATABASE_URL = `postgresql://postgres:postgres@127.0.0.1:${TEST_DB_PORT}/${TEST_DB_NAME}?connection_limit=15`;
