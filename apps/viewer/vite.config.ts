/// <reference types="vitest/config" />
import { defineConfig } from 'vite';

// The viewer is served from its own origin and embedded with sandbox="allow-scripts", so its
// document has an OPAQUE origin. Consequences that shape this config:
//  - module scripts and the stylesheet are fetched in CORS mode (Origin: null); the server must
//    answer with Access-Control-Allow-Origin: * (see the report to the infra track);
//  - no Worker can be started from the opaque origin, so pdf.js runs its worker code in-thread
//    (pre-imported in src/pdf.ts) and never fetches a worker file;
//  - no inline script or style is emitted, no module-preload polyfill, no source maps.
export default defineConfig({
  base: '/',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2023',
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
    chunkSizeWarningLimit: 4096,
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
