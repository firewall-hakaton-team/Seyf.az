/**
 * Render a PDF to canvases (fit width), and burn the watermark into the pixels when required.
 * No text layer, no annotation layer, no links, no download or print controls.
 */
import { looksLikePdf, openPdf } from './pdf';

export interface WatermarkSpec {
  enabled: boolean;
  text: string;
  code: string;
}

const MAX_PAGES = 500;

export async function renderPdf(
  container: HTMLElement,
  data: ArrayBuffer,
  watermark: WatermarkSpec,
  onProgress: (page: number, total: number) => void,
): Promise<number> {
  const bytes = new Uint8Array(data);
  if (!looksLikePdf(bytes)) throw new Error('not-a-pdf');
  container.replaceChildren();

  const task = openPdf(bytes);
  try {
    const doc = await task.promise;
    const total = Math.min(doc.numPages, MAX_PAGES);
    const cssWidth = Math.max(320, Math.min(container.clientWidth || 900, 1400) - 32);
    const dpr = Math.min(Math.max(globalThis.devicePixelRatio || 1, 1), 2);

    for (let i = 1; i <= total; i++) {
      onProgress(i, total);
      const page = await doc.getPage(i);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: (cssWidth / base.width) * dpr });

      const canvas = document.createElement('canvas');
      canvas.className = 'page';
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', `Page ${i} of ${doc.numPages}`);
      container.append(canvas);

      await page.render({ canvas, viewport }).promise;
      if (watermark.enabled) drawWatermark(canvas, watermark.text, watermark.code, dpr);
      page.cleanup();
    }
    if (doc.numPages > total) {
      const note = document.createElement('p');
      note.className = 'note';
      note.textContent = `Showing the first ${total} of ${doc.numPages} pages.`;
      container.append(note);
    }
    return doc.numPages;
  } finally {
    await task.destroy();
  }
}

/**
 * Tiled diagonal mark plus an opaque footer band carrying the code. Drawn into the bitmap, so a
 * screenshot carries it; a determined leaker who controls their own client can still remove it.
 */
export function drawWatermark(canvas: HTMLCanvasElement, text: string, code: string, dpr: number): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  const font = Math.max(11 * dpr, Math.round(Math.min(w, h) / 40));
  const label = `${text} · ${code}`;

  ctx.save();
  ctx.font = `600 ${font}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  ctx.textBaseline = 'middle';
  const tw = ctx.measureText(label).width;
  const stepX = tw + font * 4;
  const stepY = font * 7;
  const diag = Math.hypot(w, h);
  ctx.translate(w / 2, h / 2);
  ctx.rotate(-Math.PI / 6);
  let row = 0;
  for (let y = -diag / 2; y < diag / 2; y += stepY, row++) {
    const shift = row % 2 === 0 ? 0 : stepX / 2;
    for (let x = -diag / 2 - shift; x < diag / 2; x += stepX) {
      // two passes so the mark stays visible on both light and dark page content
      ctx.fillStyle = 'rgba(255, 255, 255, 0.10)';
      ctx.fillText(label, x + 1, y + 1);
      ctx.fillStyle = 'rgba(20, 30, 40, 0.15)';
      ctx.fillText(label, x, y);
    }
  }
  ctx.restore();

  // Footer band with the code, always legible.
  const band = Math.round(font * 2);
  ctx.save();
  ctx.fillStyle = 'rgba(12, 18, 24, 0.86)';
  ctx.fillRect(0, h - band, w, band);
  ctx.fillStyle = '#ffffff';
  ctx.font = `600 ${Math.round(font * 0.82)}px ui-monospace, "SF Mono", Menlo, Consolas, monospace`;
  ctx.textBaseline = 'middle';
  let footer = `WATERMARK ${code} · ${text}`;
  const max = w - font * 2;
  while (ctx.measureText(footer).width > max && footer.length > 12) footer = footer.slice(0, -2);
  ctx.fillText(footer, font, h - band / 2);
  ctx.restore();
}
