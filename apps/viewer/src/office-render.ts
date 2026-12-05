/**
 * View-only render of DOCX and XLSX text onto canvases, with the same burned-in watermark as PDFs.
 * Document content never becomes DOM: it is drawn with fillText, so there is nothing to select,
 * script or style, and no text layer (same as the PDF path). Layout is deliberately simple: DOCX as
 * wrapped paragraphs on portrait pages, XLSX as a grid on landscape pages, wide sheets split into
 * column bands. Formatting, images, charts and formulas (only cached values) are not reproduced.
 */
import type { OfficeDoc, Sheet } from './office';
import { drawWatermark, type WatermarkSpec } from './render';

const MAX_PAGES = 500;
const MAX_ROWS_PER_SHEET = 20_000;
const MAX_COLS = 200;
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

interface PageCtx {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
}

/** Strip control characters (except tab/newline) and bidi overrides before drawing. */
function clean(s: string): string {
  return s.replace(/[\u0000-\u0008\u000b-\u001f\u007f‪-‮⁦-⁩]/g, '').replace(/\t/g, '    ');
}

class Pager {
  readonly pages: PageCtx[] = [];
  truncated = false;
  constructor(
    private readonly container: HTMLElement,
    readonly w: number,
    readonly h: number,
  ) {}

  next(): PageCtx | null {
    if (this.pages.length >= MAX_PAGES) {
      this.truncated = true;
      return null;
    }
    const canvas = document.createElement('canvas');
    canvas.className = 'page';
    canvas.width = this.w;
    canvas.height = this.h;
    canvas.setAttribute('role', 'img');
    this.container.append(canvas);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no-canvas');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, this.w, this.h);
    const p = { canvas, ctx };
    this.pages.push(p);
    return p;
  }
}

function wrap(ctx: CanvasRenderingContext2D, text: string, max: number): string[] {
  const lines: string[] = [];
  for (const hard of text.split('\n')) {
    let line = '';
    for (const word of hard.split(/(?<= )/)) {
      if (ctx.measureText(line + word).width <= max) {
        line += word;
        continue;
      }
      if (line) lines.push(line.trimEnd());
      line = '';
      // a single word wider than the line: break it by characters
      let w = word;
      while (ctx.measureText(w).width > max && w.length > 1) {
        let n = w.length - 1;
        while (n > 1 && ctx.measureText(w.slice(0, n)).width > max) n = Math.floor(n * 0.9);
        lines.push(w.slice(0, n));
        w = w.slice(n);
      }
      line = w;
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

function ellipsize(ctx: CanvasRenderingContext2D, text: string, max: number): string {
  const t = text.replace(/\s*\n\s*/g, ' ');
  if (ctx.measureText(t).width <= max) return t;
  let lo = 0;
  let hi = t.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(t.slice(0, mid) + '…').width <= max) lo = mid;
    else hi = mid - 1;
  }
  return t.slice(0, lo) + '…';
}

function docxPages(pager: Pager, doc: Extract<OfficeDoc, { kind: 'docx' }>): void {
  const W = pager.w;
  const margin = Math.round(W * 0.08);
  const bottom = pager.h - Math.round(W * 0.1); // keep clear of the watermark footer band
  const body = Math.max(10, Math.round(W / 62));
  const max = W - margin * 2;
  let page = pager.next();
  let y = margin;
  for (const para of doc.paragraphs) {
    if (!page) return;
    const size = para.heading === 1 ? Math.round(body * 1.6) : para.heading === 2 ? Math.round(body * 1.25) : body;
    const lh = Math.round(size * 1.45);
    page.ctx.font = `${para.heading ? 600 : 400} ${size}px ${FONT}`;
    const lines = para.text.trim() === '' ? [''] : wrap(page.ctx, clean(para.text), max);
    if (para.heading) y += Math.round(size * 0.4);
    for (const line of lines) {
      if (y + lh > bottom) {
        page = pager.next();
        if (!page) return;
        page.ctx.font = `${para.heading ? 600 : 400} ${size}px ${FONT}`;
        y = margin;
      }
      page.ctx.fillStyle = '#1b1f23';
      page.ctx.textBaseline = 'top';
      page.ctx.fillText(line, margin, y);
      y += lh;
    }
    y += Math.round(size * 0.5);
  }
}

function colName(n: number): string {
  let s = '';
  for (let x = n; x > 0; x = Math.floor((x - 1) / 26)) s = String.fromCharCode(65 + ((x - 1) % 26)) + s;
  return s;
}

function sheetPages(pager: Pager, sheet: Sheet, notes: string[]): void {
  const W = pager.w;
  const margin = Math.round(W * 0.04);
  const bottom = pager.h - Math.round(W * 0.07);
  const size = Math.max(9, Math.round(W / 95));
  const rowH = Math.round(size * 1.8);
  const pad = Math.round(size * 0.5);
  const usable = W - margin * 2;

  // Rows that hold data, in order; cells keyed by row then column.
  const byRow = new Map<number, Map<number, string>>();
  let maxCol = 0;
  for (const c of sheet.cells) {
    if (c.col > MAX_COLS) continue;
    let r = byRow.get(c.row);
    if (!r) byRow.set(c.row, (r = new Map()));
    r.set(c.col, clean(c.text));
    maxCol = Math.max(maxCol, c.col);
  }
  let rows = [...byRow.keys()].sort((a, b) => a - b);
  if (rows.length > MAX_ROWS_PER_SHEET) {
    rows = rows.slice(0, MAX_ROWS_PER_SHEET);
    notes.push(`Long sheets: only the first ${MAX_ROWS_PER_SHEET} rows are shown.`);
  }
  if (sheet.cells.some((c) => c.col > MAX_COLS)) notes.push(`Wide sheets: only the first ${MAX_COLS} columns are shown.`);
  maxCol = Math.max(maxCol, 1);

  // Column widths from content, capped.
  const probe = pager.pages[0]?.ctx ?? document.createElement('canvas').getContext('2d');
  if (!probe) throw new Error('no-canvas');
  probe.font = `400 ${size}px ${FONT}`;
  const minW = size * 3;
  const capW = Math.round(usable * 0.35);
  const widths: number[] = [0];
  for (let c = 1; c <= maxCol; c++) widths[c] = minW;
  for (const r of rows) {
    for (const [c, t] of byRow.get(r) ?? []) {
      const need = Math.ceil(probe.measureText(t.length > 200 ? t.slice(0, 200) : t).width) + pad * 2;
      widths[c] = Math.min(capW, Math.max(widths[c] ?? minW, need));
    }
  }
  const rnW = Math.ceil(probe.measureText(String(rows[rows.length - 1] ?? 1)).width) + pad * 2 + size;

  // Column bands that fit the page width.
  const bands: [number, number][] = [];
  let start = 1;
  let acc = rnW;
  for (let c = 1; c <= maxCol; c++) {
    const w = widths[c] ?? minW;
    if (acc + w > usable && c > start) {
      bands.push([start, c - 1]);
      start = c;
      acc = rnW;
    }
    acc += w;
  }
  bands.push([start, maxCol]);

  for (const [from, to] of bands) {
    let i = 0;
    do {
      const page = pager.next();
      if (!page) return;
      const { ctx } = page;
      let y = margin;
      ctx.textBaseline = 'middle';
      ctx.font = `600 ${Math.round(size * 1.15)}px ${FONT}`;
      ctx.fillStyle = '#1b1f23';
      const band = bands.length > 1 ? `  ·  columns ${colName(from)}–${colName(to)}` : '';
      ctx.fillText(ellipsize(ctx, `${clean(sheet.name)}${band}`, usable), margin, y + rowH / 2);
      y += rowH + Math.round(size * 0.4);

      let bandW = 0;
      for (let c = from; c <= to; c++) bandW += widths[c] ?? minW;
      const drawRow = (label: string, cellsOf: (c: number) => string, header: boolean) => {
        let x = margin;
        ctx.fillStyle = header ? '#e9edf0' : '#f6f8f9';
        ctx.fillRect(x, y, rnW, rowH);
        if (header) ctx.fillRect(x + rnW, y, bandW, rowH);
        ctx.strokeStyle = '#c9d1d6';
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 0.5, y + 0.5, rnW, rowH);
        ctx.fillStyle = '#5b6670';
        ctx.font = `${header ? 600 : 400} ${size}px ${FONT}`;
        ctx.fillText(label, x + pad, y + rowH / 2);
        x += rnW;
        for (let c = from; c <= to; c++) {
          const w = widths[c] ?? minW;
          ctx.strokeRect(x + 0.5, y + 0.5, w, rowH);
          const t = cellsOf(c);
          if (t) {
            ctx.fillStyle = header ? '#5b6670' : '#1b1f23';
            ctx.fillText(ellipsize(ctx, t, w - pad * 2), x + pad, y + rowH / 2);
          }
          x += w;
        }
        y += rowH;
      };
      drawRow('', (c) => colName(c), true);
      while (i < rows.length && y + rowH <= bottom) {
        const r = rows[i]!;
        const cells = byRow.get(r);
        drawRow(String(r), (c) => cells?.get(c) ?? '', false);
        i++;
      }
    } while (i < rows.length);
  }
}

export async function renderOffice(
  container: HTMLElement,
  doc: OfficeDoc,
  watermark: WatermarkSpec,
  onProgress: (page: number, total: number) => void,
): Promise<number> {
  container.replaceChildren();
  const cssWidth = Math.max(320, Math.min(container.clientWidth || 900, 1400) - 32);
  const dpr = Math.min(Math.max(globalThis.devicePixelRatio || 1, 1), 2);
  const w = Math.floor(cssWidth * dpr);
  // A4 proportions: portrait for text, landscape for sheets.
  const h = Math.floor(doc.kind === 'docx' ? w * 1.4142 : w / 1.4142);
  const pager = new Pager(container, w, h);
  const notes: string[] = [];

  if (doc.kind === 'docx') docxPages(pager, doc);
  else {
    for (const sheet of doc.sheets) {
      if (pager.truncated) break;
      if (sheet.cells.length === 0) continue;
      sheetPages(pager, sheet, notes);
    }
  }
  if (pager.pages.length === 0) pager.next(); // an empty document still shows one (marked) page

  const total = pager.pages.length;
  for (const [i, p] of pager.pages.entries()) {
    onProgress(i + 1, total);
    p.canvas.setAttribute('aria-label', `Page ${i + 1} of ${total}`);
    if (watermark.enabled) drawWatermark(p.canvas, watermark.text, watermark.code, dpr);
    // yield so the status line can update on long documents
    if (i % 20 === 19) await new Promise((r) => setTimeout(r, 0));
  }
  if (pager.truncated) notes.push(`Showing the first ${MAX_PAGES} pages.`);
  for (const n of new Set(notes)) {
    const note = document.createElement('p');
    note.className = 'note';
    note.textContent = n;
    container.append(note);
  }
  return total;
}
