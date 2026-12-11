import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'url';
import { dirname } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.ts'],
    exclude: ['node_modules', 'dist', 'tests/visual/**', '**/__mocks__/**', '**/playwright/**', 'tests/export/auditor/_*.ts'],
    // R76: the deletion tool's settle interval between its two verification listing passes is 0 in the default suite (the second pass runs at once); tests of the real interval set it themselves.
    env: { FT_DELETION_SETTLE_MS: '0' },
    testTimeout: 10000,
    hookTimeout: 10000,
    setupFiles: ['./vitest.setup.ts'],
    fileParallelism: false,
  },
  resolve: {
    alias: {
      '@forge/api': `${__dirname}/tests/__mocks__/forge-api.ts`,
      '@forge/bridge': `${__dirname}/tests/__mocks__/forge-bridge.ts`,
    },
  },
});
