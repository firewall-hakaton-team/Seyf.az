/**
 * Leak canary for DOCX (issue #68). Before encryption, the sender's browser adds an external
 * "attached template" relationship to word/settings.xml that points at a one-off canary URL. Seyf's
 * viewer never follows it (no network in the viewer origin), but desktop Word fetches the template
 * when the file is opened, so a copy opened outside Seyf calls home and the sender is told.
 *
 * Server-blind: the token is made here; the server only ever stores sha256(token).
 *
 * The package is rewritten by copying every untouched part byte for byte (still compressed) and
 * storing only the changed parts uncompressed. If Word already attached a template (it usually
 * points at Normal.dotm), that relationship is retargeted to the canary instead of adding a second
 * one. Refuses (CanaryError) rather than guesses: ZIP64, encrypted or unknown-method entries, a
 * missing settings part, or a template whose relationship cannot be found.
 */

export class CanaryError extends Error {
  override name = 'CanaryError';
}

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const SETTINGS = 'word/settings.xml';
const SETTINGS_RELS = 'word/_rels/settings.xml.rels';
const REL_ID = 'rIdSeyfCanary';
const REL_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/attachedTemplate';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_PKG_RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const MAX_PART = 16 * 1024 * 1024;

/** CT_Settings children that come before w:attachedTemplate (ECMA-376 Part 1, 17.15.1.78). */
const BEFORE = [
  'writeProtection', 'view', 'zoom', 'removePersonalInformation', 'removeDateAndTime',
  'doNotDisplayPageBoundaries', 'displayBackgroundShape', 'printPostScriptOverText',
  'printFractionalCharacterWidth', 'printFormsData', 'embedTrueTypeFonts', 'embedSystemFonts',
  'saveSubsetFonts', 'saveFormsData', 'mirrorMargins', 'alignBordersAndEdges',
  'bordersDoNotSurroundHeader', 'bordersDoNotSurroundFooter', 'gutterAtTop', 'hideSpellingErrors',
  'hideGrammaticalErrors', 'activeWritingStyle', 'proofState', 'formsDesign',
];

export function isDocx(name: string, type: string): boolean {
  return /\.docx$/i.test(name) || type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
}

const b64url = (b: Uint8Array) => {
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

/** A fresh canary: the token goes into the file, only the hash goes to the server. */
export async function newCanary(): Promise<{ token: string; tokenHash: string }> {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const token = b64url(raw);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  raw.fill(0);
  return { token, tokenHash: b64url(hash) };
}

export function canaryUrl(origin: string, token: string): string {
  return `${origin.replace(/\/+$/, '')}/api/canary/${token}`;
}

/* ---------- zip ---------- */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = (CRC_TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8)) >>> 0;
  return (c ^ 0xffffffff) >>> 0;
}

interface Entry {
  name: string;
  nameBytes: Uint8Array;
  flags: number;
  method: number;
  time: number;
  date: number;
  crc: number;
  csize: number;
  size: number;
  /** compressed bytes, as stored */
  data: Uint8Array;
}

export function readEntries(bytes: Uint8Array): Entry[] {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (o: number) => v.getUint16(o, true);
  const u32 = (o: number) => v.getUint32(o, true);
  if (bytes.length < 22 || u32(0) !== SIG_LOCAL) throw new CanaryError('not-zip');
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i--) {
    if (u32(i) === SIG_EOCD && i + 22 + u16(i + 20) === bytes.length) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new CanaryError('no-eocd');
  const count = u16(eocd + 10);
  const cdSize = u32(eocd + 12);
  const cdOffset = u32(eocd + 16);
  if (u16(eocd + 4) !== 0 || u16(eocd + 6) !== 0 || u16(eocd + 8) !== count) throw new CanaryError('multi-disk');
  if (count === 0xffff || cdOffset === 0xffffffff || cdOffset + cdSize > eocd) throw new CanaryError('zip64');

  const dec = new TextDecoder('utf-8', { fatal: true });
  const out: Entry[] = [];
  const seen = new Set<string>();
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (p + 46 > cdOffset + cdSize || u32(p) !== SIG_CENTRAL) throw new CanaryError('bad-central-entry');
    const flags = u16(p + 8);
    const method = u16(p + 10);
    const csize = u32(p + 20);
    const size = u32(p + 24);
    const nameLen = u16(p + 28);
    const end = p + 46 + nameLen + u16(p + 30) + u16(p + 32);
    const lo = u32(p + 42);
    if (flags & 0x1) throw new CanaryError('encrypted');
    if (method !== 0 && method !== 8) throw new CanaryError('unsupported-method');
    if (csize === 0xffffffff || size === 0xffffffff || lo === 0xffffffff) throw new CanaryError('zip64');
    if (lo + 30 > cdOffset || u32(lo) !== SIG_LOCAL) throw new CanaryError('bad-local-header');
    const start = lo + 30 + u16(lo + 26) + u16(lo + 28);
    if (start + csize > cdOffset) throw new CanaryError('bad-offset');
    const nameBytes = bytes.slice(p + 46, p + 46 + nameLen);
    let name: string;
    try {
      name = dec.decode(nameBytes);
    } catch {
      throw new CanaryError('bad-name');
    }
    if (seen.has(name.toLowerCase())) throw new CanaryError('duplicate-entry');
    seen.add(name.toLowerCase());
    out.push({
      name, nameBytes, flags, method, time: u16(p + 12), date: u16(p + 14), crc: u32(p + 16), csize, size,
      data: bytes.subarray(start, start + csize),
    });
    p = end;
  }
  return out;
}

async function inflate(e: Entry): Promise<Uint8Array> {
  if (e.size > MAX_PART) throw new CanaryError('too-large');
  let out: Uint8Array;
  if (e.method === 0) out = e.data.slice();
  else {
    const stream = new Blob([new Uint8Array(e.data)]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    try {
      out = new Uint8Array(await new Response(stream).arrayBuffer());
    } catch {
      throw new CanaryError('inflate-failed');
    }
  }
  if (out.length !== e.size || crc32(out) !== e.crc) throw new CanaryError('crc-mismatch');
  return out;
}

function stored(prev: Entry | undefined, name: string, data: Uint8Array): Entry {
  return {
    name,
    nameBytes: new TextEncoder().encode(name),
    flags: 0x800, // UTF-8 names
    method: 0,
    time: prev?.time ?? 0,
    date: prev?.date ?? 0x21, // 1980-01-01
    crc: crc32(data),
    csize: data.length,
    size: data.length,
    data,
  };
}

export function writeZip(entries: Entry[]): Uint8Array {
  let localLen = 0;
  let cdLen = 0;
  for (const e of entries) {
    localLen += 30 + e.nameBytes.length + e.csize;
    cdLen += 46 + e.nameBytes.length;
  }
  const out = new Uint8Array(localLen + cdLen + 22);
  const v = new DataView(out.buffer);
  const offsets: number[] = [];
  let p = 0;
  for (const e of entries) {
    offsets.push(p);
    // Sizes and CRC go in the local header, so the data-descriptor bit (3) is cleared.
    const flags = e.flags & ~0x8;
    v.setUint32(p, SIG_LOCAL, true);
    v.setUint16(p + 4, 20, true);
    v.setUint16(p + 6, flags, true);
    v.setUint16(p + 8, e.method, true);
    v.setUint16(p + 10, e.time, true);
    v.setUint16(p + 12, e.date, true);
    v.setUint32(p + 14, e.crc, true);
    v.setUint32(p + 18, e.csize, true);
    v.setUint32(p + 22, e.size, true);
    v.setUint16(p + 26, e.nameBytes.length, true);
    v.setUint16(p + 28, 0, true);
    out.set(e.nameBytes, p + 30);
    out.set(e.data, p + 30 + e.nameBytes.length);
    p += 30 + e.nameBytes.length + e.csize;
  }
  const cd = p;
  entries.forEach((e, i) => {
    v.setUint32(p, SIG_CENTRAL, true);
    v.setUint16(p + 4, 20, true);
    v.setUint16(p + 6, 20, true);
    v.setUint16(p + 8, e.flags & ~0x8, true);
    v.setUint16(p + 10, e.method, true);
    v.setUint16(p + 12, e.time, true);
    v.setUint16(p + 14, e.date, true);
    v.setUint32(p + 16, e.crc, true);
    v.setUint32(p + 20, e.csize, true);
    v.setUint32(p + 24, e.size, true);
    v.setUint16(p + 28, e.nameBytes.length, true);
    v.setUint32(p + 42, offsets[i]!, true);
    out.set(e.nameBytes, p + 46);
    p += 46 + e.nameBytes.length;
  });
  v.setUint32(p, SIG_EOCD, true);
  v.setUint16(p + 8, entries.length, true);
  v.setUint16(p + 10, entries.length, true);
  v.setUint32(p + 12, p - cd, true);
  v.setUint32(p + 16, cd, true);
  return out;
}

/* ---------- OOXML edits ---------- */

const xmlAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** Add <w:attachedTemplate r:id=…/> in schema order, declaring xmlns:r on the root if needed. */
export function patchSettings(xml: string): string {
  const root = /<w:settings\b[^>]*>/.exec(xml);
  if (!root) throw new CanaryError('no-settings-root');
  if (/<w:attachedTemplate\b/.test(xml)) throw new CanaryError('has-template');
  let open = root[0];
  const rPrefix = /\sxmlns:r="([^"]*)"/.exec(open);
  if (rPrefix && rPrefix[1] !== NS_R) throw new CanaryError('r-prefix-taken');
  if (!rPrefix) open = open.replace(/\/?>$/, (m) => ` xmlns:r="${NS_R}"${m}`);
  let body = xml.slice(0, root.index) + open + xml.slice(root.index + root[0].length);
  const from = root.index + open.length;

  // Insert after the last element that must come before attachedTemplate, else first in the root.
  let at = from;
  for (const tag of BEFORE) {
    const re = new RegExp(`<w:${tag}\\b(?:[^>]*?/>|[\\s\\S]*?</w:${tag}>)`, 'g');
    re.lastIndex = from;
    for (let m = re.exec(body); m; m = re.exec(body)) at = Math.max(at, m.index + m[0].length);
  }
  body = body.slice(0, at) + `<w:attachedTemplate r:id="${REL_ID}"/>` + body.slice(at);
  return body;
}

export function patchSettingsRels(xml: string | null, url: string): string {
  const rel = `<Relationship Id="${REL_ID}" Type="${REL_TYPE}" Target="${xmlAttr(url)}" TargetMode="External"/>`;
  if (xml === null) {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<Relationships xmlns="${NS_PKG_RELS}">${rel}</Relationships>`;
  }
  if (xml.includes(`Id="${REL_ID}"`)) throw new CanaryError('already-armed');
  const close = xml.lastIndexOf('</Relationships>');
  if (close < 0) throw new CanaryError('bad-rels');
  return xml.slice(0, close) + rel + xml.slice(close);
}

/** Return a copy of the DOCX that fetches `url` when Word opens it. The input is not changed. */
export async function armDocx(docx: Uint8Array, url: string): Promise<Uint8Array> {
  if (!/^https:\/\/[^\s"<>]+$/.test(url)) throw new CanaryError('bad-url');
  const entries = readEntries(docx);
  const find = (n: string) => entries.find((e) => e.name.toLowerCase() === n);
  const settings = find(SETTINGS);
  if (!settings) throw new CanaryError('no-settings');
  const rels = find(SETTINGS_RELS);
  const dec = new TextDecoder('utf-8', { fatal: true });
  const enc = new TextEncoder();
  let sXml: string;
  let rXml: string | null;
  try {
    sXml = dec.decode(await inflate(settings));
    rXml = rels ? dec.decode(await inflate(rels)) : null;
  } catch (e) {
    throw e instanceof CanaryError ? e : new CanaryError('not-utf8');
  }
  // Word itself usually writes an attached template (Normal.dotm). Then the canary takes over that
  // relationship: settings.xml stays as it is and only the template's target changes.
  const existing = existingTemplateId(sXml);
  if (existing !== null) {
    if (rXml === null) throw new CanaryError('bad-rels');
    const newRels = stored(rels, rels!.name, enc.encode(retargetRel(rXml, existing, url)));
    return writeZip(entries.map((e) => (e === rels ? newRels : e)));
  }
  const newSettings = stored(settings, settings.name, enc.encode(patchSettings(sXml)));
  const newRels = stored(rels, rels?.name ?? SETTINGS_RELS, enc.encode(patchSettingsRels(rXml, url)));
  const out = entries.map((e) => (e === settings ? newSettings : e === rels ? newRels : e));
  if (!rels) out.push(newRels);
  return writeZip(out);
}

/** The relationship id of an existing <w:attachedTemplate>, or null when there is none. */
export function existingTemplateId(settingsXml: string): string | null {
  const t = /<w:attachedTemplate\b[^>]*>/.exec(settingsXml);
  if (!t) return null;
  const id = /\s[A-Za-z_][\w.-]*:id="([^"]+)"/.exec(t[0]);
  if (!id) throw new CanaryError('bad-template');
  return id[1]!;
}

/** Point the relationship `id` at the canary URL as an external attached template. */
export function retargetRel(relsXml: string, id: string, url: string): string {
  const re = /<Relationship\b[^>]*\/>|<Relationship\b[^>]*>[\s\S]*?<\/Relationship>/g;
  let hits = 0;
  const out = relsXml.replace(re, (el) => {
    const m = /\sId="([^"]*)"/.exec(el);
    if (!m || m[1] !== id) return el;
    hits++;
    return `<Relationship Id="${xmlAttr(id)}" Type="${REL_TYPE}" Target="${xmlAttr(url)}" TargetMode="External"/>`;
  });
  if (hits !== 1) throw new CanaryError('bad-rels');
  return out;
}
