import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';
export default defineConfig({
  root: resolve(import.meta.dirname, '../..'),
  test: {
    include: ['vendor/hermes-shared/src/*.test.ts', 'apps/mobile/src/**/*.test.ts', 'apps/mobile/test/**/*.test.ts'],
    environment: 'node',
    maxWorkers: 2,
  },
});
