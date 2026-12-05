/**
 * Seyf viewer frame. Runs at https://view.seyf.localhost inside <iframe sandbox="allow-scripts">,
 * i.e. in an opaque origin with connect-src 'none'. It holds one document's plaintext, briefly,
 * and never sees keys, tokens or sealed keys.
 *
 * Protocol (packages/contracts): the parent posts { type: VIEWER_HANDSHAKE } with one MessagePort;
 * from then on all traffic is ViewerRequest/ViewerResponse over that port.
 */
import { VIEWER_HANDSHAKE, type ViewerRequest, type ViewerResponse } from '@seyf/contracts';
import { readOffice } from './office';
import { renderOffice } from './office-render';
import { looksLikePdf } from './pdf';
import { renderPdf } from './render';
import { scanFile } from './scan';

const APP_ORIGIN = import.meta.env.VITE_APP_ORIGIN ?? 'https://seyf.localhost';
const MAX_BYTES = 110 * 1024 * 1024;

const pagesEl = document.getElementById('pages') as HTMLElement;
const statusEl = document.getElementById('status') as HTMLElement;

function status(text: string | null): void {
  statusEl.textContent = text ?? '';
  statusEl.hidden = text === null;
}

let port: MessagePort | null = null;
let queue: Promise<void> = Promise.resolve();

window.addEventListener('message', (event: MessageEvent) => {
  if (port) return; // exactly one handshake per document
  if (event.source !== window.parent || event.origin !== APP_ORIGIN) return;
  const data = event.data as unknown;
  if (typeof data !== 'object' || data === null || (data as { type?: unknown }).type !== VIEWER_HANDSHAKE) return;
  const p = event.ports[0];
  if (!p) return;
  port = p;
  port.onmessage = (e: MessageEvent) => {
    queue = queue.then(() => handle(e.data as unknown)).catch(() => undefined);
  };
  port.start();
  send({ kind: 'ready' });
  status('Ready.');
});

function send(msg: ViewerResponse): void {
  port?.postMessage(msg);
}

function isRequest(x: unknown): x is ViewerRequest {
  if (typeof x !== 'object' || x === null) return false;
  const r = x as Record<string, unknown>;
  if (!(r.data instanceof ArrayBuffer) || r.data.byteLength > MAX_BYTES) return false;
  if (r.kind === 'render') {
    const w = r.watermark as Record<string, unknown> | undefined;
    return !!w && typeof w.enabled === 'boolean' && typeof w.text === 'string' && typeof w.code === 'string';
  }
  if (r.kind === 'scan') return typeof r.fileName === 'string' && typeof r.mimeType === 'string';
  return false;
}

async function handle(msg: unknown): Promise<void> {
  if (!isRequest(msg)) {
    send({ kind: 'error', message: 'bad-request' });
    return;
  }
  try {
    if (msg.kind === 'render') {
      status('Rendering…');
      const progress = (i: number, n: number) => status(`Rendering page ${i} of ${n}…`);
      const pages = await renderDocument(msg.data, msg.watermark, progress);
      status(null);
      send({ kind: 'rendered', pages });
    } else {
      status('Checking…');
      const r = await scanFile(msg.data, msg.fileName, msg.mimeType);
      status('Check finished.');
      send({ kind: 'scanned', verdict: r.verdict, rules: r.rules, counts: r.counts });
    }
  } catch (err) {
    // Generic reason only: no document content, no stack.
    const name = err instanceof Error && err.name ? err.name : 'Error';
    status('This document could not be processed.');
    send({ kind: 'error', message: msg.kind === 'render' ? `render-failed:${name}` : `scan-failed:${name}` });
  }
}

/** The format comes from the bytes, never from a name or a declared type: PDF, else DOCX/XLSX, else refuse. */
async function renderDocument(
  data: ArrayBuffer,
  watermark: Extract<ViewerRequest, { kind: 'render' }>['watermark'],
  progress: (i: number, n: number) => void,
): Promise<number> {
  const bytes = new Uint8Array(data);
  if (looksLikePdf(bytes)) return renderPdf(pagesEl, data, watermark, progress);
  const doc = await readOffice(bytes);
  if (!doc) throw new Error('unsupported-format');
  return renderOffice(pagesEl, doc, watermark, progress);
}

// No "save image as" menu on the pages. Cosmetic only: the plaintext is on this machine anyway.
document.addEventListener('contextmenu', (e) => e.preventDefault());
