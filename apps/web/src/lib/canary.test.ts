import { describe, expect, it } from 'vitest';
import { armDocx, CanaryError, canaryUrl, crc32, newCanary, patchSettings, patchSettingsRels, readEntries, writeZip } from './canary';

const enc = new TextEncoder();
const dec = new TextDecoder();
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const SETTINGS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:settings ${W}><w:zoom w:percent="100"/><w:proofState w:spelling="clean"/><w:defaultTabStop w:val="720"/></w:settings>`;

async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const s = new Blob([new Uint8Array(data)]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

async function entry(name: string, text: string, compress = true) {
  const raw = enc.encode(text);
  const data = compress ? await deflate(raw) : raw;
  return { name, nameBytes: enc.encode(name), flags: 0x808, method: compress ? 8 : 0, time: 0, date: 0x21, crc: crc32(raw), csize: data.length, size: raw.length, data };
}

async function docx(parts: Record<string, string>) {
  return writeZip(await Promise.all(Object.entries(parts).map(([n, t]) => entry(n, t))));
}

async function read(zip: Uint8Array, name: string): Promise<string> {
  const e = readEntries(zip).find((x) => x.name === name);
  if (!e) throw new Error(`missing ${name}`);
  if (e.method === 0) return dec.decode(e.data);
  const s = new Blob([new Uint8Array(e.data)]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return dec.decode(await new Response(s).arrayBuffer());
}

const URL_ = 'https://seyf.localhost/api/canary/abc_DEF-123';

describe('canary', () => {
  it('makes a 43-char token and its sha256', async () => {
    const c = await newCanary();
    expect(c.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(c.tokenHash).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(c.tokenHash).not.toBe(c.token);
    expect(canaryUrl('https://seyf.localhost/', c.token)).toBe(`https://seyf.localhost/api/canary/${c.token}`);
  });

  it('puts attachedTemplate after proofState and before defaultTabStop, declaring r:', () => {
    const out = patchSettings(SETTINGS);
    expect(out).toContain('xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"');
    expect(out.indexOf('<w:attachedTemplate r:id="rIdSeyfCanary"/>')).toBeGreaterThan(out.indexOf('<w:proofState'));
    expect(out.indexOf('<w:attachedTemplate')).toBeLessThan(out.indexOf('<w:defaultTabStop'));
  });

  it('refuses a document that already has a template', () => {
    expect(() => patchSettings(SETTINGS.replace('<w:defaultTabStop', '<w:attachedTemplate r:id="x"/><w:defaultTabStop'))).toThrow(CanaryError);
  });

  it('adds the relationship to existing rels and creates rels when missing', () => {
    const made = patchSettingsRels(null, URL_);
    expect(made).toContain(`Target="${URL_}" TargetMode="External"`);
    const added = patchSettingsRels('<Relationships xmlns="x"><Relationship Id="rId1" Type="t" Target="a"/></Relationships>', URL_);
    expect(added).toMatch(/rId1.*rIdSeyfCanary.*<\/Relationships>$/);
    expect(() => patchSettingsRels(added, URL_)).toThrow(CanaryError);
  });

  it('arms a DOCX: untouched parts are copied byte for byte, the zip stays valid', async () => {
    const doc = `<w:document ${W}><w:body><w:p><w:r><w:t>Gizli</w:t></w:r></w:p></w:body></w:document>`;
    const src = await docx({ '[Content_Types].xml': '<Types/>', 'word/document.xml': doc, 'word/settings.xml': SETTINGS });
    const before = readEntries(src);
    const out = await armDocx(src, URL_);
    const after = readEntries(out);

    expect(after.map((e) => e.name)).toEqual(['[Content_Types].xml', 'word/document.xml', 'word/settings.xml', 'word/_rels/settings.xml.rels']);
    const d0 = before.find((e) => e.name === 'word/document.xml')!;
    const d1 = after.find((e) => e.name === 'word/document.xml')!;
    expect(d1.method).toBe(8);
    expect(Buffer.from(d1.data).equals(Buffer.from(d0.data))).toBe(true);
    expect(await read(out, 'word/document.xml')).toBe(doc);
    expect(await read(out, 'word/settings.xml')).toContain('<w:attachedTemplate r:id="rIdSeyfCanary"/>');
    expect(await read(out, 'word/_rels/settings.xml.rels')).toContain(URL_);
    for (const e of after) if (e.method === 0) expect(crc32(e.data)).toBe(e.crc);
    // the input is left alone
    expect(Buffer.from(src).equals(Buffer.from(await docx({ '[Content_Types].xml': '<Types/>', 'word/document.xml': doc, 'word/settings.xml': SETTINGS })))).toBe(true);
  });

  it('refuses non-zip, a DOCX without settings, and a non-https URL', async () => {
    await expect(armDocx(enc.encode('hello world, not a zip at all'), URL_)).rejects.toThrow(CanaryError);
    const noSettings = await docx({ 'word/document.xml': '<w:document/>' });
    await expect(armDocx(noSettings, URL_)).rejects.toThrow('no-settings');
    const ok = await docx({ 'word/settings.xml': SETTINGS });
    await expect(armDocx(ok, 'http://evil/x')).rejects.toThrow('bad-url');
  });

  it('takes over the template Word already attached (Normal.dotm), leaving settings.xml alone', async () => {
    const settings = SETTINGS.replace('<w:defaultTabStop', '<w:attachedTemplate r:id="rId1"/><w:defaultTabStop');
    const rels =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/attachedTemplate" Target="file:///C:\\Users\\x\\Normal.dotm" TargetMode="External"/></Relationships>';
    const src = await docx({ 'word/settings.xml': settings, 'word/_rels/settings.xml.rels': rels });
    const out = await armDocx(src, URL_);
    expect(await read(out, 'word/settings.xml')).toBe(settings);
    const r = await read(out, 'word/_rels/settings.xml.rels');
    expect(r).toContain(`<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/attachedTemplate" Target="${URL_}" TargetMode="External"/>`);
    expect(r).not.toContain('Normal.dotm');
    // a template whose relationship is missing is refused
    await expect(armDocx(await docx({ 'word/settings.xml': settings, 'word/_rels/settings.xml.rels': rels.replace('rId1', 'rId9') }), URL_)).rejects.toThrow('bad-rels');
  });
});
