/**
 * Static triage: small, explainable rules over the bytes and the name. No code from the file runs.
 * Findings are fixed codes (safe for the audit log); the verdict follows from them.
 */
import { archiveReader, isZip, listEntries } from './zip.ts';

export const FINDINGS = [
  'EICAR',
  'EXECUTABLE_PE',
  'EXECUTABLE_ELF',
  'EXECUTABLE_MACHO',
  'OOXML_MACROS',
  'OOXML_EXTERNAL_RELATIONSHIP',
  'PDF_JAVASCRIPT',
  'PDF_OPEN_ACTION',
  'PDF_LAUNCH',
  'PDF_EMBEDDED_FILE',
  'SCRIPT_EXTENSION',
  'DOUBLE_EXTENSION',
] as const;
export type Finding = (typeof FINDINGS)[number];
export type Verdict = 'clean' | 'suspicious' | 'malicious';

const MALICIOUS: ReadonlySet<Finding> = new Set(['EICAR', 'EXECUTABLE_PE', 'EXECUTABLE_ELF', 'EXECUTABLE_MACHO']);

// The standard anti-malware test string (eicar.org), split so this source file is not itself flagged.
const EICAR = Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$' + 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*', 'latin1');

const SCRIPT_EXT = new Set(['js', 'vbs', 'ps1', 'bat', 'hta', 'lnk']);
const RISKY_EXT = new Set([...SCRIPT_EXT, 'exe', 'scr', 'com', 'pif', 'cmd', 'msi', 'jse', 'vbe', 'wsf']);
const DOC_EXT = new Set(['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'rtf', 'csv', 'jpg', 'jpeg', 'png', 'gif', 'zip']);

export interface TriageResult {
  verdict: Verdict;
  findings: Finding[];
}

export function triage(bytes: Buffer, filename: string): TriageResult {
  const found = new Set<Finding>();
  inspectBytes(bytes, found, 0);
  inspectName(filename, found);
  const findings = FINDINGS.filter((f) => found.has(f));
  const verdict: Verdict = findings.some((f) => MALICIOUS.has(f)) ? 'malicious' : findings.length ? 'suspicious' : 'clean';
  return { verdict, findings };
}

function inspectBytes(b: Buffer, found: Set<Finding>, depth: number): void {
  if (b.includes(EICAR)) found.add('EICAR');
  const exe = executableKind(b);
  if (exe) found.add(exe);
  if (isPdf(b)) inspectPdf(b, found);
  if (isZip(b)) inspectZip(b, found, depth);
}

function executableKind(b: Buffer): Finding | null {
  if (b.length >= 64 && b[0] === 0x4d && b[1] === 0x5a) {
    const pe = b.readUInt32LE(0x3c);
    if (pe + 4 <= b.length && b.readUInt32LE(pe) === 0x00004550) return 'EXECUTABLE_PE';
  }
  if (b.length >= 4 && b[0] === 0x7f && b[1] === 0x45 && b[2] === 0x4c && b[3] === 0x46) return 'EXECUTABLE_ELF';
  if (b.length >= 8) {
    const m = b.readUInt32BE(0);
    if (m === 0xfeedface || m === 0xfeedfacf || m === 0xcefaedfe || m === 0xcffaedfe) return 'EXECUTABLE_MACHO';
    // Fat Mach-O shares 0xCAFEBABE with Java class files; a fat header has a small architecture count.
    if (m === 0xcafebabe && b.readUInt32BE(4) > 0 && b.readUInt32BE(4) < 20) return 'EXECUTABLE_MACHO';
  }
  return null;
}

function isPdf(b: Buffer): boolean {
  return b.subarray(0, 1024).includes('%PDF-');
}

function inspectPdf(b: Buffer, found: Set<Finding>): void {
  // PDF names may hide letters as #xx escapes (/J#61vaScript): decode them before matching.
  const text = b.toString('latin1').replace(/#([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
  if (/\/JavaScript\b|\/JS\b/.test(text)) found.add('PDF_JAVASCRIPT');
  if (/\/OpenAction\b|\/AA\b/.test(text)) found.add('PDF_OPEN_ACTION');
  if (/\/Launch\b/.test(text)) found.add('PDF_LAUNCH');
  if (/\/EmbeddedFiles?\b/.test(text)) found.add('PDF_EMBEDDED_FILE');
}

function inspectZip(b: Buffer, found: Set<Finding>, depth: number): void {
  const entries = listEntries(b);
  if (!entries) return;
  const readEntry = archiveReader(b);
  for (const e of entries) {
    const lower = e.name.toLowerCase();
    if (lower.endsWith('vbaproject.bin')) found.add('OOXML_MACROS');
    if (lower.endsWith('.rels')) {
      const xml = readEntry(e)?.toString('utf8') ?? '';
      if (hasExternalRelationship(xml)) found.add('OOXML_EXTERNAL_RELATIONSHIP');
    } else if (depth === 0 && e.size > 0 && e.size <= 16 * 1024 * 1024 && !lower.endsWith('/')) {
      // One level into an archive: an executable or the test string inside a zip counts too.
      const inner = readEntry(e);
      if (inner) {
        if (inner.includes(EICAR)) found.add('EICAR');
        const exe = executableKind(inner);
        if (exe) found.add(exe);
      }
      inspectName(e.name, found);
    }
  }
}

/** An external target other than a plain hyperlink: remote templates, OLE links, images, frames. */
function hasExternalRelationship(xml: string): boolean {
  for (const m of xml.matchAll(/<Relationship\b[^>]*>/g)) {
    const tag = m[0];
    if (!/TargetMode\s*=\s*["']External["']/i.test(tag)) continue;
    if (/Type\s*=\s*["'][^"']*\/hyperlink["']/i.test(tag)) continue;
    return true;
  }
  return false;
}

function inspectName(name: string, found: Set<Finding>): void {
  const base = (name.split(/[\\/]/).pop() ?? '').toLowerCase().replace(/[\s.]+$/, '');
  const parts = base.split('.').map((p) => p.trim());
  if (parts.length < 2) return;
  const last = parts[parts.length - 1] ?? '';
  if (SCRIPT_EXT.has(last)) found.add('SCRIPT_EXTENSION');
  if (parts.length >= 3 && RISKY_EXT.has(last) && DOC_EXT.has(parts[parts.length - 2] ?? '')) found.add('DOUBLE_EXTENSION');
}
