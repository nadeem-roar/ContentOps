import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: { '@': path.resolve(__dirname, './src') },
  },
  test: {
    environment: 'node',
    // supabase/tests skip themselves unless TEST_DATABASE_URL is set (npm run test:db).
    include: ['src/**/*.test.ts', 'supabase/tests/**/*.test.ts'],
  },
});
