/**
 * pdf.js, core API only, configured for an opaque-origin sandbox.
 *
 * The frame runs with `sandbox="allow-scripts"` and CSP `connect-src 'none'`, so:
 *  - a real Worker cannot be created (opaque origin) — we pre-import the worker module into this
 *    bundle and expose it as `globalThis.pdfjsWorker`, which makes pdf.js use its in-thread
 *    "fake worker" without fetching or importing anything at run time;
 *  - nothing may be fetched — no cMap, standard-font, ICC or WASM URLs are configured, and
 *    `useWorkerFetch: false` keeps the worker side from trying.
 * Not shipped: web/viewer.html, pdf_viewer, the annotation/text/XFA layers, pdf.sandbox, quickjs.
 */
import * as pdfjsWorker from 'pdfjs-dist/build/pdf.worker.mjs';
import { getDocument, VerbosityLevel, type PDFDocumentLoadingTask } from 'pdfjs-dist';

(globalThis as unknown as { pdfjsWorker: unknown }).pdfjsWorker = pdfjsWorker;

export function openPdf(data: Uint8Array): PDFDocumentLoadingTask {
  return getDocument({
    data,
    enableXfa: false,
    stopAtErrors: true,
    useSystemFonts: false,
    useWorkerFetch: false,
    useWasm: false,
    disableWorkerRendering: true,
    verbosity: VerbosityLevel.ERRORS,
  });
}

/** "%PDF-" within the first 1024 bytes (the spec tolerates a short prefix). */
export function looksLikePdf(bytes: Uint8Array): boolean {
  const n = Math.min(bytes.length - 5, 1024);
  for (let i = 0; i <= n; i++) {
    if (bytes[i] === 0x25 && bytes[i + 1] === 0x50 && bytes[i + 2] === 0x44 && bytes[i + 3] === 0x46 && bytes[i + 4] === 0x2d) return true;
  }
  return false;
}
