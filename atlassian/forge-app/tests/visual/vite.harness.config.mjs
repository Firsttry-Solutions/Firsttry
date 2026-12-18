import { defineConfig } from 'vite';
import path from 'path';
import { fileURLToPath } from 'url';
const here = path.dirname(fileURLToPath(import.meta.url));
export default defineConfig({
  root: here, base: './',
  resolve: { alias: { '@forge/bridge': path.resolve(here, '../__mocks__/forge-bridge.ts') } },
  build: { outDir: process.env.FT_HARNESS_OUT || path.resolve(here, '../../../../../brand_harness'), emptyOutDir: true, rollupOptions: { input: path.resolve(here, 'harness.html') } },
});
