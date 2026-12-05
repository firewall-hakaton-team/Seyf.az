/**
 * Text extraction from DOCX and XLSX (Office Open XML: a ZIP of XML parts), for the policy check and
 * for the canvas render. No DOM: a small, strict XML tokenizer walks the parts; DOCTYPEs are refused
 * (OOXML never has one), so no entity expansion. Anything unexpected throws, and the caller turns that
 * into "not scanned" (never "clean") or a render error.
 */
import { ZipArchive, isZip, type ZipLimits } from './zip';

export type OfficeKind = 'docx' | 'xlsx';

export interface DocxParagraph {
  text: string;
  /** 1 = title / heading 1, 2 = other headings, 0 = body */
  heading: 0 | 1 | 2;
}

export interface SheetCell {
  row: number; // 1-based
  col: number; // 1-based
  text: string;
}

export interface Sheet {
  name: string;
  cells: SheetCell[];
}

export type OfficeDoc =
  | { kind: 'docx'; paragraphs: DocxParagraph[]; scanText: string; complete: boolean }
  | { kind: 'xlsx'; sheets: Sheet[]; scanText: string; complete: boolean };

/* ------------------------------------------------------------------ */
/* XML tokenizer                                                       */
/* ------------------------------------------------------------------ */

export class XmlError extends Error {
  override name = 'XmlError';
}

interface XmlHandler {
  open?(local: string, attrs: string, selfClosing: boolean): void;
  close?(local: string): void;
  text?(text: string): void;
}

// comment | CDATA | PI/declaration | DOCTYPE or other <! | tag | text
const TOKEN = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|(<!)|<(\/?)([^\s/>!?]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|([^<]+)/y;

function localName(qname: string): string {
  const i = qname.indexOf(':');
  return i < 0 ? qname : qname.slice(i + 1);
}

const ENTITY = /&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|amp|lt|gt|quot|apos);/g;

export function decodeEntities(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(ENTITY, (m, e: string) => {
    if (e === 'amp') return '&';
    if (e === 'lt') return '<';
    if (e === 'gt') return '>';
    if (e === 'quot') return '"';
    if (e === 'apos') return "'";
    const cp = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff) ? String.fromCodePoint(cp) : m;
  });
}

export function walkXml(xml: string, h: XmlHandler): void {
  TOKEN.lastIndex = 0;
  let pos = 0;
  while (pos < xml.length) {
    TOKEN.lastIndex = pos;
    const m = TOKEN.exec(xml);
    if (!m) throw new XmlError('malformed');
    pos = TOKEN.lastIndex;
    if (m[2]) throw new XmlError('doctype'); // <!DOCTYPE …> or any other <! construct
    if (m[1] !== undefined) {
      h.text?.(m[1]);
    } else if (m[4] !== undefined) {
      const local = localName(m[4]);
      if (m[3] === '/') h.close?.(local);
      else {
        const self = m[6] === '/';
        h.open?.(local, m[5] ?? '', self);
        if (self) h.close?.(local);
      }
    } else if (m[7] !== undefined) {
      h.text?.(decodeEntities(m[7]));
    }
  }
}

/** Value of attribute `name` (exact qualified name, e.g. "r" or "r:id") in a raw attribute string. */
export function attr(raw: string, name: string): string | null {
  const re = new RegExp(`(?:^|\\s)${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
  const m = re.exec(raw);
  return m ? decodeEntities(m[1] ?? m[2] ?? '') : null;
}

/* ------------------------------------------------------------------ */
/* Package detection                                                   */
/* ------------------------------------------------------------------ */

export function officeKindOf(zip: ZipArchive): OfficeKind | null {
  if (!zip.has('[Content_Types].xml')) return null;
  if (zip.has('word/document.xml')) return 'docx';
  if (zip.has('xl/workbook.xml')) return 'xlsx';
  return null;
}

/** Cheap check (central directory only, nothing inflated). */
export function sniffOffice(bytes: Uint8Array, limits?: ZipLimits): OfficeKind | null {
  if (!isZip(bytes)) return null;
  try {
    return officeKindOf(ZipArchive.open(bytes, limits));
  } catch {
    return null;
  }
}

/** Parts whose content we do not read; their presence makes a clean result "not scanned". */
const OPAQUE_PARTS = /^(word|xl)\/(embeddings|activeX)\//i;

/* ------------------------------------------------------------------ */
/* DOCX                                                                */
/* ------------------------------------------------------------------ */

/**
 * Text runs (w:t), plus deleted and field-code text for the scan, with paragraph/tab/break structure.
 * Paragraphs nest (text boxes hold their own w:p inside a run), so paragraph state is a stack; the
 * mc:Fallback branch repeats the text box content for old readers and is skipped.
 */
function docxPart(xml: string, forScan: boolean): DocxParagraph[] {
  const out: DocxParagraph[] = [];
  type Para = { buf: string; heading: 0 | 1 | 2; list: boolean };
  const paras: Para[] = [];
  let inText = 0;
  let skip = 0; // inside mc:Fallback
  let tabStops = 0; // inside w:tabs (tab stop definitions, not text)
  const cells: string[][] = [];
  const rows: string[][] = [];
  const top = () => paras[paras.length - 1];

  const emit = (p: DocxParagraph) => {
    const cell = cells[cells.length - 1];
    if (cell) cell.push(p.text);
    else out.push(p);
  };
  walkXml(xml, {
    open(local, raw, self) {
      if (local === 'Fallback') {
        if (!self) skip++;
        return;
      }
      if (skip > 0) return;
      if (local === 't' || (forScan && (local === 'delText' || local === 'instrText'))) {
        if (!self) inText++;
      } else if (local === 'tabs') {
        if (!self) tabStops++;
      } else if (local === 'tab') {
        const p = top();
        if (p && tabStops === 0 && inText === 0) p.buf += '\t';
      } else if (local === 'br' || local === 'cr') {
        const p = top();
        if (p) p.buf += '\n';
      } else if (local === 'p') {
        if (!self) paras.push({ buf: '', heading: 0, list: false });
        else emit({ text: '', heading: 0 });
      } else if (local === 'pStyle') {
        const p = top();
        const v = (attr(raw, 'w:val') ?? '').toLowerCase();
        if (p && (v === 'title' || v === 'heading1')) p.heading = 1;
        else if (p && /^(heading|subtitle)/.test(v)) p.heading = 2;
      } else if (local === 'numPr') {
        const p = top();
        if (p) p.list = true;
      } else if (local === 'tr') {
        if (!self) rows.push([]);
      } else if (local === 'tc') {
        if (!self) cells.push([]);
      }
    },
    close(local) {
      if (local === 'Fallback') {
        skip = Math.max(0, skip - 1);
        return;
      }
      if (skip > 0) return;
      if (local === 't' || local === 'delText' || local === 'instrText') inText = Math.max(0, inText - 1);
      else if (local === 'tabs') tabStops = Math.max(0, tabStops - 1);
      else if (local === 'p') {
        const p = paras.pop();
        if (p) emit({ text: (p.list ? '• ' : '') + p.buf, heading: p.heading });
      } else if (local === 'tc') {
        const c = cells.pop();
        rows[rows.length - 1]?.push((c ?? []).filter((x) => x.trim()).join(' '));
      } else if (local === 'tr') {
        const r = rows.pop();
        if (r) emit({ text: r.join('  |  '), heading: 0 });
      }
    },
    text(t) {
      const p = top();
      if (skip === 0 && inText > 0 && p) p.buf += t;
    },
  });
  return out;
}

async function readDocx(zip: ZipArchive): Promise<OfficeDoc> {
  const body = docxPart(await zip.readText('word/document.xml'), false);
  const scanParts: string[] = [];
  const extra = zip.entries
    .map((e) => e.name)
    .filter((n) => /^word\/(document|header\d*|footer\d*|footnotes|endnotes|comments)\.xml$/i.test(n))
    .sort();
  for (const n of extra) scanParts.push(docxPart(await zip.readText(n), true).map((p) => p.text).join('\n'));
  const complete = !zip.entries.some((e) => OPAQUE_PARTS.test(e.name));
  return { kind: 'docx', paragraphs: body, scanText: scanParts.join('\n\n'), complete };
}

/* ------------------------------------------------------------------ */
/* XLSX                                                                */
/* ------------------------------------------------------------------ */

/** Collect the text of every <t> element (outside phonetic runs), one string per `unit` element. */
function textUnits(xml: string, unit: string): string[] {
  const out: string[] = [];
  let buf: string | null = null;
  let inT = 0;
  let phonetic = 0;
  walkXml(xml, {
    open(local, _raw, self) {
      if (self) return;
      if (local === unit) buf = '';
      else if (local === 't') inT++;
      else if (local === 'rPh') phonetic++;
    },
    close(local) {
      if (local === unit) {
        out.push(buf ?? '');
        buf = null;
      } else if (local === 't') inT = Math.max(0, inT - 1);
      else if (local === 'rPh') phonetic = Math.max(0, phonetic - 1);
    },
    text(t) {
      if (buf !== null && inT > 0 && phonetic === 0) buf += t;
    },
  });
  return out;
}

export function colIndex(ref: string): number {
  const m = /^([A-Za-z]{1,3})/.exec(ref);
  if (!m) return 0;
  let n = 0;
  for (const ch of m[1]!.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

function sheetCells(xml: string, shared: string[]): SheetCell[] {
  const cells: SheetCell[] = [];
  let row = 0;
  let col = 0;
  let cell: { row: number; col: number; type: string; v: string; inline: string } | null = null;
  let inV = false;
  let inT = 0;
  walkXml(xml, {
    open(local, raw, self) {
      if (local === 'row') {
        const r = Number(attr(raw, 'r'));
        row = Number.isInteger(r) && r > 0 ? r : row + 1;
        col = 0;
      } else if (local === 'c') {
        const ref = attr(raw, 'r');
        const c = ref ? colIndex(ref) : 0;
        col = c > 0 ? c : col + 1;
        cell = { row: row || 1, col, type: attr(raw, 't') ?? 'n', v: '', inline: '' };
        if (self) cell = null;
      } else if (local === 'v' && cell && !self) inV = true;
      else if (local === 't' && cell && !self) inT++;
    },
    close(local) {
      if (local === 'v') inV = false;
      else if (local === 't') inT = Math.max(0, inT - 1);
      else if (local === 'c' && cell) {
        let text: string;
        if (cell.type === 's') text = shared[Number(cell.v)] ?? '';
        else if (cell.type === 'inlineStr') text = cell.inline;
        else if (cell.type === 'b') text = cell.v === '1' ? 'TRUE' : cell.v === '0' ? 'FALSE' : cell.v;
        else text = cell.v;
        if (text !== '') cells.push({ row: cell.row, col: cell.col, text });
        cell = null;
      }
    },
    text(t) {
      if (!cell) return;
      if (inV) cell.v += t;
      else if (inT > 0) cell.inline += t;
    },
  });
  return cells;
}

function resolveTarget(target: string): string {
  const t = target.startsWith('/') ? target.slice(1) : `xl/${target}`;
  const parts: string[] = [];
  for (const seg of t.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg !== '.' && seg !== '') parts.push(seg);
  }
  return parts.join('/');
}

async function readXlsx(zip: ZipArchive): Promise<OfficeDoc> {
  const shared = zip.has('xl/sharedStrings.xml') ? textUnits(await zip.readText('xl/sharedStrings.xml'), 'si') : [];

  // Sheet order and names from the workbook; targets from its relationships.
  const declared: { name: string; rid: string | null }[] = [];
  walkXml(await zip.readText('xl/workbook.xml'), {
    open(local, raw) {
      if (local === 'sheet') declared.push({ name: attr(raw, 'name') ?? '', rid: attr(raw, 'r:id') });
    },
  });
  const rels = new Map<string, string>();
  if (zip.has('xl/_rels/workbook.xml.rels')) {
    walkXml(await zip.readText('xl/_rels/workbook.xml.rels'), {
      open(local, raw) {
        const id = attr(raw, 'Id');
        const target = attr(raw, 'Target');
        if (local === 'Relationship' && id && target && attr(raw, 'TargetMode') !== 'External') rels.set(id, resolveTarget(target));
      },
    });
  }
  const sheetPaths = zip.entries.map((e) => e.name).filter((n) => /^xl\/worksheets\/[^/]+\.xml$/i.test(n));
  const order: { name: string; path: string }[] = [];
  const taken = new Set<string>();
  for (const d of declared) {
    const p = d.rid ? rels.get(d.rid) : undefined;
    const hit = p && sheetPaths.find((s) => s.toLowerCase() === p.toLowerCase());
    if (hit && !taken.has(hit.toLowerCase())) {
      order.push({ name: d.name, path: hit });
      taken.add(hit.toLowerCase());
    }
  }
  // Any worksheet part the workbook did not list is still read (and scanned).
  const num = (s: string) => Number(/(\d+)\.xml$/i.exec(s)?.[1] ?? 0);
  for (const s of sheetPaths.sort((a, b) => num(a) - num(b))) {
    if (!taken.has(s.toLowerCase())) order.push({ name: s.replace(/^.*\//, '').replace(/\.xml$/i, ''), path: s });
  }

  const sheets: Sheet[] = [];
  const scan: string[] = [];
  for (const o of order) {
    const cells = sheetCells(await zip.readText(o.path), shared);
    sheets.push({ name: o.name, cells });
    // Row-wise text for the detectors: cells of one row on one line, so labels sit next to values.
    let line = -1;
    const lines: string[] = [o.name];
    for (const c of [...cells].sort((a, b) => a.row - b.row || a.col - b.col)) {
      if (c.row !== line) {
        lines.push('');
        line = c.row;
      }
      lines[lines.length - 1] += (lines[lines.length - 1] ? '\t' : '') + c.text;
    }
    scan.push(lines.join('\n'));
  }
  // Every shared string, used or not, plus comments and drawing text boxes.
  scan.push(shared.join('\n'));
  for (const n of zip.entries.map((e) => e.name).filter((x) => /^xl\/(comments\d*|drawings\/drawing\d*)\.xml$/i.test(x))) {
    scan.push(textUnits(await zip.readText(n), n.toLowerCase().includes('drawing') ? 'p' : 'comment').join('\n'));
  }
  const complete = !zip.entries.some((e) => OPAQUE_PARTS.test(e.name));
  return { kind: 'xlsx', sheets, scanText: scan.join('\n\n'), complete };
}

/* ------------------------------------------------------------------ */

/** Returns null when the bytes are not a DOCX/XLSX package; throws when they are one but cannot be read. */
export async function readOffice(bytes: Uint8Array, limits?: ZipLimits): Promise<OfficeDoc | null> {
  if (!isZip(bytes)) return null;
  let zip: ZipArchive;
  try {
    zip = ZipArchive.open(bytes, limits);
  } catch {
    return null;
  }
  const kind = officeKindOf(zip);
  if (kind === 'docx') return readDocx(zip);
  if (kind === 'xlsx') return readXlsx(zip);
  return null;
}
