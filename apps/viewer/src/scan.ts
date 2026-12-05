/**
 * Text extraction for the policy check. Three outcomes, and "not scanned" is never reported as clean:
 *  - PDF with a usable text layer → scanned;
 *  - DOCX / XLSX (detected from the ZIP content, not the name) → text of the XML parts → scanned;
 *    a package that cannot be read completely (limits, damage, embedded objects) → not scanned;
 *  - text/* and .txt/.csv/.json/.md → decoded as UTF-8 (UTF-16 if a BOM says so) → scanned;
 *  - anything else, an image-only PDF, or a text too long to scan completely → not scanned
 *    (unless something was already found, in which case it is flagged).
 */
import type { PolicyRule, Verdict } from '@seyf/contracts';
import { detectAll, summarize } from './detectors';
import { readOffice } from './office';
import { looksLikePdf, openPdf } from './pdf';
import { isZip } from './zip';

export interface ScanOutcome {
  verdict: Verdict;
  rules: PolicyRule[];
  counts: Partial<Record<PolicyRule, number>>;
}

/** Upper bound on characters handed to the detectors. */
const MAX_CHARS = 16_000_000;
/** Below this many non-space characters per page on average, treat the PDF as image-only. */
const MIN_TEXT_PER_PAGE = 16;
const MAX_SCAN_PAGES = 2000;

const TEXT_EXT = /\.(txt|csv|json|md)$/i;

function isTextual(fileName: string, mimeType: string): boolean {
  const mime = mimeType.toLowerCase().split(';')[0]?.trim() ?? '';
  return mime.startsWith('text/') || mime === 'application/json' || TEXT_EXT.test(fileName);
}

function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  return new TextDecoder('utf-8', { fatal: false, ignoreBOM: false }).decode(bytes);
}

async function pdfText(bytes: Uint8Array): Promise<{ text: string; complete: boolean } | null> {
  const task = openPdf(bytes);
  try {
    const doc = await task.promise;
    const pages = Math.min(doc.numPages, MAX_SCAN_PAGES);
    const parts: string[] = [];
    let length = 0;
    let complete = pages === doc.numPages;
    for (let i = 1; i <= pages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      for (const item of content.items) {
        if (!('str' in item)) continue;
        parts.push(item.str, item.hasEOL ? '\n' : ' ');
        length += item.str.length + 1;
      }
      parts.push('\n');
      page.cleanup();
      if (length > MAX_CHARS) {
        complete = complete && i === pages;
        break;
      }
    }
    const text = parts.join('');
    const visible = text.replace(/\s+/g, '').length;
    if (pages === 0 || visible / pages < MIN_TEXT_PER_PAGE) return null; // image-only or near-empty
    return { text, complete };
  } finally {
    await task.destroy();
  }
}

export async function scanFile(data: ArrayBuffer, fileName: string, mimeType: string): Promise<ScanOutcome> {
  const bytes = new Uint8Array(data);
  let text: string;
  let complete: boolean;

  if (looksLikePdf(bytes)) {
    const r = await pdfText(bytes);
    if (!r) return { verdict: 'not-scanned', rules: [], counts: {} };
    ({ text, complete } = r);
  } else if (isZip(bytes)) {
    let doc;
    try {
      doc = await readOffice(bytes);
    } catch {
      return { verdict: 'not-scanned', rules: [], counts: {} };
    }
    if (!doc) return { verdict: 'not-scanned', rules: [], counts: {} };
    text = doc.scanText;
    complete = doc.complete;
  } else if (isTextual(fileName, mimeType)) {
    text = decodeText(bytes);
    complete = true;
  } else {
    return { verdict: 'not-scanned', rules: [], counts: {} };
  }

  if (text.length > MAX_CHARS) {
    text = text.slice(0, MAX_CHARS);
    complete = false;
  }
  const { rules, counts } = summarize(detectAll(text));
  if (rules.length > 0) return { verdict: 'flagged', rules, counts };
  return { verdict: complete ? 'clean' : 'not-scanned', rules: [], counts: {} };
}
