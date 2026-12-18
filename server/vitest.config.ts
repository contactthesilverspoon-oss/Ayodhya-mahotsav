import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    testTimeout: 15000,
    clearMocks: true,
    restoreMocks: true,
    env: {
      MONGOMS_VERSION: '8.0.4',
    },
  },
});
