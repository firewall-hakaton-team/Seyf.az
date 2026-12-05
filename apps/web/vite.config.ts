/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Production output must satisfy the app CSP (docs/plan.md §3):
 *   script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; require-trusted-types-for 'script'; …
 * so: no inline script (module-preload polyfill off), no inline style, no source maps, no data: inlining.
 *
 * `--mode harness` builds a test-only variant (auth bypassed, see src/harness/) into a different
 * folder. In every other mode __SEYF_HARNESS__ is the literal `false`, the harness import is dead
 * code, and the bundler drops it — `npm run check:dist` greps dist to prove it.
 */
export default defineConfig(({ mode }) => {
  const harness = mode === 'harness';
  return {
    base: '/',
    plugins: [react()],
    define: {
      __SEYF_HARNESS__: JSON.stringify(harness),
    },
    build: {
      outDir: harness ? (process.env.SEYF_HARNESS_OUT ?? 'dist-harness') : 'dist',
      emptyOutDir: true,
      sourcemap: false,
      target: 'es2023',
      assetsInlineLimit: 0,
      modulePreload: { polyfill: false },
      chunkSizeWarningLimit: 1024,
    },
    test: {
      environment: 'node',
      include: ['src/**/*.test.ts'],
    },
  };
});
