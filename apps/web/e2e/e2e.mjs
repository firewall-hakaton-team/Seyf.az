import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import zlib from 'node:zlib';
import os from 'node:os';
import qrcode from 'qrcode-generator';

const APP = 'http://127.0.0.1:5173', NOWASM = 'http://127.0.0.1:5176', HOOK = 'http://127.0.0.1:5178';
const SHOTS = process.env.SEYF_SHOTS ?? fileURLToPath(new URL('./shots/', import.meta.url)); fs.mkdirSync(SHOTS, { recursive: true });
const LEYLA = { sub: '6f1c2b3a-4d5e-4f60-8a71-9b2c3d4e5f60', email: 'leyla@seyf.local', name: 'Leyla Məmmədova', roles: ['seyf-auditor'], accessToken: 'harness:6f1c2b3a-4d5e-4f60-8a71-9b2c3d4e5f60' };
const RAUF = { sub: '7a2d3c4b-5e6f-4a70-9b81-ac3d4e5f6071', email: 'rauf@seyf.local', name: 'Rauf Əliyev', roles: [], accessToken: 'harness:7a2d3c4b-5e6f-4a70-9b81-ac3d4e5f6071' };

const results = []; const consoleLog = [];
const ok = (name, cond, extra = '') => { results.push({ name, pass: !!cond, extra }); console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`); };
const shot = (page, n) => page.screenshot({ path: `${SHOTS}${n}.png`, fullPage: true });

function makePdf(lines) {
  const esc = (l) => l.replace(/[()\\]/g, '\\$&');
  const content = 'BT /F1 16 Tf 72 720 Td ' + lines.map((l, i) => `${i ? '0 -26 Td ' : ''}(${esc(l)}) Tj `).join('') + 'ET';
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${content.length} >>\nstream\n${content}\nendstream`];
  let out = '%PDF-1.4\n'; const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('') + `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** Minimal ZIP (deflate) writer, for DOCX/XLSX fixtures. */
function makeZip(files) {
  const local = []; const central = []; let off = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text, 'utf8'); const body = zlib.deflateRawSync(raw); const nb = Buffer.from(name, 'utf8'); const crc = zlib.crc32(raw);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(nb.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(nb.length, 28); ch.writeUInt32LE(off, 42);
    local.push(lh, nb, body); central.push(ch, nb); off += 30 + nb.length + body.length;
  }
  const cd = Buffer.concat(central); const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...local, cd, end]);
}
const CT_XML = '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>';
function makeDocx(paras) {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const body = paras.map((p, i) => `<w:p>${i === 0 ? '<w:pPr><w:pStyle w:val="Title"/></w:pPr>' : ''}<w:r><w:t xml:space="preserve">${p}</w:t></w:r></w:p>`).join('');
  return makeZip({ '[Content_Types].xml': CT_XML, 'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?><w:document ${W}><w:body>${body}</w:body></w:document>` });
}
function makeXlsx(rows) {
  const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
  const shared = []; const idx = (t) => (shared.includes(t) ? shared.indexOf(t) : shared.push(t) - 1);
  const col = (i) => String.fromCharCode(65 + i);
  const data = rows.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => typeof v === 'number' ? `<c r="${col(ci)}${ri + 1}"><v>${v}</v></c>` : `<c r="${col(ci)}${ri + 1}" t="s"><v>${idx(v)}</v></c>`).join('')}</row>`).join('');
  return makeZip({
    '[Content_Types].xml': CT_XML,
    'xl/workbook.xml': `<workbook ${NS} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Hesablar" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/sharedStrings.xml': `<sst ${NS}>${shared.map((t) => `<si><t>${t}</t></si>`).join('')}</sst>`,
    'xl/worksheets/sheet1.xml': `<worksheet ${NS}><sheetData>${data}</sheetData></worksheet>`,
  });
}
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Inspect the viewer frame's canvases: count, footer band, ink, no text layer. */
async function viewerInfo(page) {
  const vf = page.frames().find((f) => f.url().startsWith('http://127.0.0.1:5174'));
  return vf.evaluate(() => {
    const all = [...document.querySelectorAll('canvas')];
    const c = all[0]; const ctx = c.getContext('2d');
    const px = ctx.getImageData(4, c.height - 4, 1, 1).data;
    const mid = ctx.getImageData(0, 0, c.width, c.height).data;
    let nonWhite = 0; for (let i = 0; i < mid.length; i += 4 * 97) if (mid[i] < 240) nonWhite++;
    return { origin: self.origin, canvases: all.length, footer: [px[0], px[1], px[2]], nonWhite, textLayer: !!document.querySelector('.textLayer, .annotationLayer'), domText: document.getElementById('pages').innerText.trim().length, w: c.width, h: c.height };
  });
}

async function ctxFor(browser, user, tag) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 940 }, acceptDownloads: true });
  await ctx.addInitScript((u) => { if (location.port === '5173' || location.port === '5176') { try { sessionStorage.setItem('seyf-harness-user', JSON.stringify(u)); } catch {} } }, user);
  const page = await ctx.newPage();
  page.on('console', (m) => consoleLog.push({ tag, type: m.type(), text: m.text(), url: m.location()?.url ?? '' }));
  page.on('pageerror', (e) => consoleLog.push({ tag, type: 'pageerror', text: String(e) }));
  return { ctx, page };
}

async function onboard(page, name) {
  await page.goto(APP + '/');
  await page.getByRole('button', { name: 'Create keys' }).click();
  const groups = await page.locator('.code-group b').allTextContents();
  await shot(page, `${name}-01-recovery-code`);
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  const labels = await page.locator('.retype .field-label').allTextContents();
  for (let i = 0; i < 3; i++) await page.locator('.retype input').nth(i).fill(groups[Number(labels[i].replace('Group ', '')) - 1].toLowerCase());
  await page.getByRole('button', { name: 'Register my keys' }).click();
  await page.getByRole('heading', { name: 'Files sent to you' }).waitFor();
  return groups.join('-');
}

async function sendFile(page, { name, mime, buffer, label, override, shotName, onBeforeOverride }) {
  await page.goto(APP + '/send');
  await page.locator('input[type=file]').setInputFiles({ name, mimeType: mime, buffer });
  const verdict = page.locator('.verdict .strong').filter({ hasText: /^(Sensitive data found|No sensitive data found|Not scanned)$/ });
  await verdict.waitFor({ timeout: 30000 });
  const vtext = await verdict.innerText();
  const rules = await page.locator('.rule-list code').allTextContents();
  await page.getByLabel('Search recipients').fill('rauf');
  await page.locator('.result', { hasText: 'rauf@seyf.local' }).click();
  await page.locator('.recipient-card').first().waitFor();
  const trust = await page.locator('.recipient-card .badge').first().innerText();
  if (label) await page.locator(`.choice:has(input[value="${label}"])`).click();
  if (onBeforeOverride) await onBeforeOverride();
  if (override) await page.locator(`.choice:has(input[value="${override}"])`).click();
  if (shotName) await shot(page, shotName);
  await page.getByRole('button', { name: 'Encrypt and send' }).click();
  await page.getByText(/Encrypted for 1 recipient/).waitFor({ timeout: 30000 });
  const id = (await page.locator('code').filter({ hasText: /^[0-9a-f-]{36}$/ }).first().innerText()).trim();
  return { id, vtext, rules, trust };
}

/* Fake camera (#30): Chromium plays this Y4M file as the webcam; each getUserMedia call re-reads it. */
const CAM = `${os.tmpdir()}/seyf-e2e-cam.y4m`;
function writeCam(text) {
  const m = text ? qrcode(0, 'M') : null;
  if (m) { m.addData(text, 'Byte'); m.make(); }
  const n = m ? m.getModuleCount() + 8 : 1, scale = 8, W = 480, H = 480, off = Math.floor((W - n * scale) / 2);
  const y = Buffer.alloc(W * H, 235);
  if (m) for (let r = 0; r < n - 8; r++) for (let c = 0; c < n - 8; c++) if (m.isDark(r, c))
    for (let dy = 0; dy < scale; dy++) y.fill(16, (off + (r + 4) * scale + dy) * W + off + (c + 4) * scale, (off + (r + 4) * scale + dy) * W + off + (c + 5) * scale);
  fs.writeFileSync(CAM, Buffer.concat([Buffer.from(`YUV4MPEG2 W${W} H${H} F10:1 Ip A1:1 C420jpeg
FRAME
`), y, Buffer.alloc(W * H / 2, 128)]));
}
writeCam(null);
const fpPayload = (user, fpText) => `SEYF-FP:1:${user.sub}:${fpText.replace(/\s+/g, '')}`;

const browser = await chromium.launch({
  ...(process.env.SEYF_BROWSER_CHANNEL ? { channel: process.env.SEYF_BROWSER_CHANNEL } : {}),
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${CAM}`],
});
try {
  /* 0. Negative control: same app, CSP without 'wasm-unsafe-eval' → libsodium must fail to start */
  {
    const { ctx, page } = await ctxFor(browser, LEYLA, 'nowasm');
    await page.goto(NOWASM + '/');
    await page.getByText(/Seyf could not start|Starting encryption engine/).first().waitFor();
    await page.waitForTimeout(2500);
    const body = await page.locator('body').innerText();
    const wasmErr = consoleLog.filter((c) => c.tag === 'nowasm' && /WebAssembly|wasm-unsafe-eval|Content Security Policy/i.test(c.text));
    ok('negative control: without wasm-unsafe-eval libsodium cannot initialise', !/Create your keys/.test(body) && wasmErr.length > 0, wasmErr[0]?.text.slice(0, 140));
    await shot(page, '00-negative-control-no-wasm');
    await ctx.close();
  }

  const L = await ctxFor(browser, LEYLA, 'leyla');
  const R = await ctxFor(browser, RAUF, 'rauf');

  /* 1. App shell + libsodium under the real CSP; onboarding */
  await L.page.goto(APP + '/');
  await L.page.getByText('Create your keys').waitFor();
  await shot(L.page, 'leyla-00-onboarding-intro');
  ok('app shell renders and libsodium initialises under the app CSP', true);
  await onboard(L.page, 'leyla');
  await onboard(R.page, 'rauf');
  ok('onboarding: keys generated, backup wrapped, registered, pinned (both users)', true);

  /* 1b. Guardian recovery (crypto-spec section 15): five guardians, three approve after comparing the code */
  {
    const G = {
      aysel: '9c4f5e6d-7081-4c92-9da3-ce5f60718293', tural: 'a15f6e7d-8192-4da3-8eb4-df60718293a4', nigar: 'b2607f8e-92a3-4eb4-9fc5-e0718293a4b5',
      elnur: 'c3718091-a3b4-4fc5-a0d6-f18293a4b5c6', sevda: 'd48291a2-b4c5-40d6-b1e7-0293a4b5c6d7',
    };
    const c = await import('@seyf/crypto'); await c.ready();
    const AYSEL = { sub: G.aysel, email: 'aysel@seyf.local', name: 'Aysel Quliyeva', roles: [], accessToken: `harness:${G.aysel}` };
    const A = await ctxFor(browser, AYSEL, 'aysel');
    await onboard(A.page, 'aysel');
    const minted = {};
    for (const n of ['tural', 'nigar', 'elnur', 'sevda']) minted[n] = JSON.parse(await (await fetch(`${HOOK}/mint-key/${G[n]}`)).text());
    // Leyla pins all five (first contact through the recipient search)
    for (const n of Object.keys(G)) {
      await L.page.goto(APP + '/send');
      await L.page.getByLabel('Search recipients').fill(n);
      await L.page.locator('.result', { hasText: `${n}@seyf.local` }).click();
      await L.page.locator('.recipient-card').first().waitFor();
    }
    await L.page.goto(APP + '/settings/security');
    await L.page.getByRole('button', { name: 'Choose guardians' }).click();
    for (const n of Object.keys(G)) await L.page.locator('.guardian-pick .check', { hasText: `${n}@seyf.local` }).locator('input').check();
    await L.page.getByRole('button', { name: 'Save guardians (5/5)' }).click();
    await L.page.locator('.guardian-list li').nth(4).waitFor();
    await shot(L.page, 'leyla-18-guardians-set');
    ok('guardians: Leyla picks five pinned contacts; the setup is stored', (await L.page.locator('.guardian-list li').count()) === 5);

    // Leyla on a new device: no keys in this browser → ask the guardians
    const L2 = await ctxFor(browser, LEYLA, 'leyla-new-device');
    await L2.page.goto(APP + '/');
    await L2.page.getByText('Your keys are not in this browser').waitFor();
    await L2.page.getByRole('button', { name: 'Ask my guardians' }).click();
    const code = (await L2.page.locator('.recovery-request-code').innerText()).trim();
    await shot(L2.page, 'leyla-19-guardian-request-code');
    ok('guardians: the new device shows an XXXX-XXXX code', /^[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(code), code);

    // Aysel compares the code: a wrong code keeps Approve disabled, the right one enables it
    await A.page.goto(APP + '/guardian-requests');
    const input = A.page.getByLabel('Code they read out to you');
    await input.fill('AAAA-AAAA' === code ? 'BBBB-BBBB' : 'AAAA-AAAA');
    await A.page.getByText('The code does not match. Do not approve.').waitFor();
    const blocked = await A.page.getByRole('button', { name: 'Approve' }).isDisabled();
    await input.fill(code.toLowerCase());
    await A.page.getByText('The code matches').waitFor();
    await shot(A.page, 'aysel-01-guardian-code-matches');
    await A.page.getByRole('button', { name: 'Approve' }).click();
    await A.page.getByText(/You approved leyla@seyf.local/).waitFor();
    ok('guardians: Approve stays disabled on a wrong code; Aysel approves on the right one', blocked);

    // Two more guardians answer through the API with their own keys
    const call = async (who, method, path, b) => {
      const res = await fetch(`${APP}/api${path}`, { method, headers: { authorization: `Bearer harness:${who}`, 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined });
      return { status: res.status, json: res.status === 200 ? await res.json() : null };
    };
    const approveAs = async (n) => {
      const k = minted[n];
      const it = (await call(G[n], 'GET', '/recovery/requests/pending')).json[0];
      const self = { userId: k.userId, edPk: c.fromB64(k.edPk), edSk: c.fromB64(k.edSk), xPk: c.fromB64(k.xPk), xSk: c.fromB64(k.xSk) };
      ok(`guardians: ${n} computes the same code`, c.recoveryRequestCode(it.requestId, c.fromB64(it.requestPk)) === code);
      const rel = c.approveRecovery({ self, ownerId: it.ownerId, setupId: it.setupId, requestId: it.requestId, requestPk: c.fromB64(it.requestPk), sealedShare: c.fromB64(it.sealedShare) });
      return (await call(G[n], 'POST', `/recovery/requests/${it.requestId}/approve`, { releasedShare: c.toB64(rel) })).status;
    };
    ok('guardians: Elnur refuses (does not count)', (await call(G.elnur, 'POST', `/recovery/requests/${(await call(G.elnur, 'GET', '/recovery/requests/pending')).json[0].requestId}/refuse`)).status === 204);
    ok('guardians: Tural approves', (await approveAs('tural')) === 204);
    await L2.page.getByText('2 of 3 guardians approved').waitFor({ timeout: 15000 });
    ok('guardians: two approvals restore nothing', await L2.page.getByText('Your keys are not in this browser').isVisible());
    ok('guardians: Nigar approves', (await approveAs('nigar')) === 204);
    await L2.page.getByRole('heading', { name: 'Files sent to you' }).waitFor({ timeout: 20000 });
    await shot(L2.page, 'leyla-20-restored-by-guardians');
    ok('guardians: third approval → the new device rebuilds Leyla\'s keys and opens the inbox', true);
    await L2.ctx.close();
    await A.ctx.close();
  }

  /* 2. Policy scan of a text file in the sandboxed frame */
  const txt = Buffer.from('Müştəri məlumatları\nFİN: 5ZK8L2M\nHesab: AZ21 NABZ 0000 0000 1370 1000 1944\n', 'utf8');
  const s1 = await sendFile(L.page, { name: 'müştəri.txt', mime: 'text/plain', buffer: txt, override: 'business-need-approved', shotName: 'leyla-03-send-flagged' });
  ok('viewer scan: text with IBAN + FIN → flagged with AZ_FIN, AZ_IBAN', s1.vtext === 'Sensitive data found' && s1.rules.join(',') === 'AZ_FIN,AZ_IBAN', `${s1.vtext} [${s1.rules}]`);
  ok('first contact shown as not verified', /Not verified/.test(s1.trust), s1.trust);
  await shot(L.page, 'leyla-04-sent-card');
  ok('send: encrypt → create → PUT → complete', /^[0-9a-f-]{36}$/.test(s1.id), s1.id);

  /* 3. PDF, confidential (watermarked) */
  const pdf = makePdf(['Quarterly treasury report', 'CONFIDENTIAL', 'Settlement account: AZ21 NABZ 0000 0000 1370 1000 1944', 'Prepared for the board, Q4 2026']);
  const s2 = await sendFile(L.page, { name: 'treasury-q4.pdf', mime: 'application/pdf', buffer: pdf, label: 'confidential', shotName: 'leyla-05-send-pdf-confidential' });
  ok('viewer scan: PDF text layer read by pdf.js in the sandbox → flagged', s2.vtext === 'Sensitive data found', `[${s2.rules}]`);

  /* 4. A binary file → not-scanned */
  const bin = Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5]);
  let blockedWithoutReason = false;
  const s3 = await sendFile(L.page, {
    name: 'archive.zip', mime: 'application/zip', buffer: bin, override: 'business-need-approved',
    onBeforeOverride: async () => { blockedWithoutReason = await L.page.getByRole('button', { name: 'Encrypt and send' }).isDisabled(); },
  });
  ok('viewer scan: zip → not-scanned (never clean)', s3.vtext === 'Not scanned', s3.vtext);
  ok('not-scanned at Internal: send disabled until a reason is chosen, then sent', blockedWithoutReason && /^[0-9a-f-]{36}$/.test(s3.id), s3.id);

  /* 5. Rauf: inbox, open text, download */
  await R.page.goto(APP + '/');
  await R.page.getByRole('tab', { name: /Ready to open\s*\(3\)/ }).waitFor();
  await shot(R.page, 'rauf-01-inbox');
  await R.page.goto(`${APP}/t/${s1.id}`);
  await R.page.getByRole('button', { name: 'Open securely' }).waitFor();
  await shot(R.page, 'rauf-02-landing');
  await R.page.getByRole('button', { name: 'Open securely' }).click();
  await R.page.getByText('Verified and decrypted in this browser').waitFor({ timeout: 30000 });
  await shot(R.page, 'rauf-03-opened-text');
  const [dl] = await Promise.all([R.page.waitForEvent('download'), R.page.getByRole('button', { name: /^Download/ }).click()]);
  const got = fs.readFileSync(await dl.path());
  ok('open: nine checks pass, download equals the original bytes', got.equals(txt), `${dl.suggestedFilename()} ${got.length} B`);

  /* 5a. Server's eye (#21): server side next to what only this browser knows; nothing decrypted goes back */
  {
    const after = [];
    const onReq = (r) => after.push(r.url() + ' ' + (r.postData() ?? ''));
    R.page.on('request', onReq);
    await R.page.locator('summary', { hasText: "Server's eye" }).click();
    const eye = R.page.locator('.server-eye');
    await eye.waitFor();
    await R.page.waitForTimeout(500);
    await shot(R.page, 'rauf-03b-server-eye');
    const serverSide = await eye.locator('.eye-server').innerText();
    const localSide = await eye.locator('.eye-local').innerText();
    ok("server's eye: ciphertext and sealed key on the server side, name and content only on the local side",
      /Your sealed file key/.test(serverSide) && /\(113 bytes\)/.test(serverSide) && !serverSide.includes('müştəri.txt') && !serverSide.includes('5ZK8L2M')
        && localSide.includes('müştəri.txt') && localSide.includes('5ZK8L2M'));
    ok("server's eye: opening the panel sends nothing decrypted", !after.some((x) => x.includes('5ZK8L2M') || x.includes('Müştəri') || x.includes(encodeURIComponent('müştəri'))), `${after.length} requests`);
    R.page.off('request', onReq);
  }

  /* 6. Rauf opens the PDF → rendered with watermark in the opaque-origin frame */
  await R.page.goto(`${APP}/t/${s2.id}`);
  await R.page.getByRole('button', { name: 'Open securely' }).click();
  await R.page.getByText(/1 page · watermarked/).waitFor({ timeout: 30000 });
  const vf = R.page.frames().find((f) => f.url().startsWith('http://127.0.0.1:5174'));
  const info = await vf.evaluate(() => {
    const c = document.querySelector('canvas');
    const ctx = c.getContext('2d');
    const px = ctx.getImageData(4, c.height - 4, 1, 1).data; // footer band
    const mid = ctx.getImageData(0, 0, c.width, c.height).data;
    let nonWhite = 0; for (let i = 0; i < mid.length; i += 4 * 97) if (mid[i] < 240) nonWhite++;
    return { origin: self.origin, canvases: document.querySelectorAll('canvas').length, footer: [px[0], px[1], px[2]], nonWhite, textLayer: !!document.querySelector('.textLayer, .annotationLayer'), w: c.width };
  });
  ok('viewer: opaque origin, 1 canvas, footer band drawn, no text/annotation layer', info.origin === 'null' && info.canvases === 1 && info.footer[0] < 60 && !info.textLayer && info.nonWhite > 50, JSON.stringify(info));
  await R.page.locator('iframe.viewer-frame').scrollIntoViewIfNeeded();
  await shot(R.page, 'rauf-04-pdf-watermarked');
  await R.page.locator('iframe.viewer-frame').screenshot({ path: `${SHOTS}rauf-05-viewer-frame.png` });
  // Sanity: a violation inside the sandboxed frame must show up in our console capture.
  await vf.evaluate(() => fetch('http://127.0.0.1:5175/csp-probe').catch(() => 0));
  await R.page.waitForTimeout(300);
  const probe = consoleLog.filter((c) => /csp-probe/.test(c.text));
  ok('sanity: CSP violations inside the viewer frame are captured (connect-src none)', probe.length > 0, probe[0]?.text.slice(0, 120));
  ok('watermarked PDF: no download button', (await R.page.getByRole('button', { name: /^Download/ }).count()) === 0);

  /* 6b. DOCX and XLSX: scanned in the frame, rendered view-only with the watermark */
  const IBAN = 'AZ21 NABZ 0000 0000 1370 1000 1944';
  const docxFlagged = makeDocx(['Ödəniş tapşırığı', 'Alan: Rauf Əliyev', `Hesab: ${IBAN}`, 'Məbləğ: 12 500 AZN']);
  const s5 = await sendFile(L.page, { name: 'ödəniş.docx', mime: DOCX_MIME, buffer: docxFlagged, label: 'confidential', shotName: 'leyla-05b-send-docx-flagged' });
  ok('viewer scan: DOCX with IBAN → flagged with AZ_IBAN', s5.vtext === 'Sensitive data found' && s5.rules.includes('AZ_IBAN'), `${s5.vtext} [${s5.rules}]`);
  const xlsxFlagged = makeXlsx([['Ad', 'Hesab', 'Məbləğ'], ['Rauf Əliyev', IBAN.replace(/ /g, ''), 12500], ['Leyla Məmmədova', 'nağd', 300]]);
  const s6 = await sendFile(L.page, { name: 'hesablar.xlsx', mime: XLSX_MIME, buffer: xlsxFlagged, label: 'confidential' });
  ok('viewer scan: XLSX with IBAN in a cell → flagged with AZ_IBAN', s6.vtext === 'Sensitive data found' && s6.rules.includes('AZ_IBAN'), `${s6.vtext} [${s6.rules}]`);
  const s7 = await sendFile(L.page, { name: 'qeydlər.docx', mime: DOCX_MIME, buffer: makeDocx(['Görüş qeydləri', 'Sabah saat 10:00, ikinci mərtəbə.']) });
  ok('viewer scan: clean DOCX → clean', s7.vtext === 'No sensitive data found', s7.vtext);
  const s8 = await sendFile(L.page, { name: 'plan.xlsx', mime: XLSX_MIME, buffer: makeXlsx([['Ay', 'Plan'], ['Yanvar', 120], ['Fevral', 135]]) });
  ok('viewer scan: clean XLSX → clean', s8.vtext === 'No sensitive data found', s8.vtext);
  const fake = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('not really a word document')]);
  const s9 = await sendFile(L.page, { name: 'fake.docx', mime: DOCX_MIME, buffer: fake, override: 'business-need-approved' });
  ok('viewer scan: broken DOCX → not-scanned (never clean)', s9.vtext === 'Not scanned', s9.vtext);

  for (const [s, kind] of [[s5, 'docx'], [s6, 'xlsx']]) {
    await R.page.goto(`${APP}/t/${s.id}`);
    await R.page.getByRole('button', { name: 'Open securely' }).click();
    await R.page.getByText(/\d+ pages? · watermarked/).waitFor({ timeout: 30000 });
    const vi = await viewerInfo(R.page);
    ok(`viewer: ${kind.toUpperCase()} rendered to canvas in the opaque-origin frame, footer band drawn, no text in the DOM`, vi.origin === 'null' && vi.canvases >= 1 && vi.footer[0] < 60 && !vi.textLayer && vi.domText === 0 && vi.nonWhite > 50, JSON.stringify(vi));
    ok(`watermarked ${kind.toUpperCase()}: no download button`, (await R.page.getByRole('button', { name: /^Download/ }).count()) === 0);
    await R.page.locator('iframe.viewer-frame').scrollIntoViewIfNeeded();
    await shot(R.page, `rauf-05${kind === 'docx' ? 'b' : 'c'}-${kind}-watermarked`);
  }
  // A clean DOCX at Internal (no watermark label): previewed, and the download stays available.
  await R.page.goto(`${APP}/t/${s7.id}`);
  await R.page.getByRole('button', { name: 'Open securely' }).click();
  await R.page.getByText(/\d+ pages?$/).first().waitFor({ timeout: 30000 });
  const [dl2] = await Promise.all([R.page.waitForEvent('download'), R.page.getByRole('button', { name: /^Download/ }).click()]);
  ok('internal DOCX: previewed without watermark, download equals the original bytes', fs.readFileSync(await dl2.path()).equals(makeDocx(['Görüş qeydləri', 'Sabah saat 10:00, ikinci mərtəbə.'])));
  // Declared DOCX that is not one: never handed to the viewer.
  await R.page.goto(`${APP}/t/${s9.id}`);
  await R.page.getByRole('button', { name: 'Open securely' }).click();
  await R.page.getByText('Marked as DOCX, but it is not one').waitFor({ timeout: 30000 });
  ok('fake DOCX: warning banner, no viewer frame', (await R.page.locator('iframe.viewer-frame').count()) === 0);

  /* 6c. Several files in one transfer: one flagged file needs a reason for all; each file comes back intact */
  {
    const files = [
      { name: 'contract.txt', mimeType: 'text/plain', buffer: Buffer.from('Service contract, nothing sensitive.\n') },
      { name: 'payments.csv', mimeType: 'text/csv', buffer: Buffer.from('payee,account\nVendor,AZ21NABZ00000000137010001944\n') },
      { name: 'scan.bin', mimeType: 'application/octet-stream', buffer: Buffer.from(Array.from({ length: 70_000 }, (_, i) => (i * 31) & 255)) },
    ];
    await L.page.goto(APP + '/send');
    await L.page.locator('input[type=file]').setInputFiles(files);
    await L.page.locator('.verdict .strong').filter({ hasText: /^Sensitive data found$/ }).waitFor({ timeout: 30000 });
    await L.page.getByLabel('Search recipients').fill('rauf');
    await L.page.locator('.result', { hasText: 'rauf@seyf.local' }).click();
    await L.page.locator('.recipient-card').first().waitFor();
    await L.page.locator('.choice:has(input[value="internal"])').click();
    const asked = await L.page.getByRole('radiogroup', { name: 'Override reason' }).isVisible();
    const blocked = !(await L.page.getByRole('button', { name: 'Encrypt and send' }).isEnabled());
    ok('multi-file: one flagged file of three asks for a reason for the whole transfer', asked && blocked);
    await L.page.locator('.choice:has(input[value="recipient-authorised"])').click();
    await shot(L.page, 'leyla-20-multi-send');
    await L.page.getByRole('button', { name: 'Encrypt and send' }).click();
    await L.page.getByText(/Encrypted for 1 recipient/).waitFor({ timeout: 30000 });
    const id = (await L.page.locator('code').filter({ hasText: /^[0-9a-f-]{36}$/ }).first().innerText()).trim();
    await R.page.goto(`${APP}/t/${id}`);
    await R.page.getByRole('button', { name: 'Open securely' }).click();
    await R.page.getByRole('heading', { name: '3 files' }).waitFor({ timeout: 30000 });
    await shot(R.page, 'rauf-20-multi-opened');
    const same = [];
    for (const [i, f] of files.entries()) {
      await R.page.locator('.file-choice').nth(i).click();
      const [d] = await Promise.all([R.page.waitForEvent('download'), R.page.getByRole('button', { name: `Download ${f.name}` }).click()]);
      same.push(d.suggestedFilename() === f.name && fs.readFileSync(await d.path()).equals(f.buffer));
    }
    ok('multi-file: three files in one transfer, each download equals the original bytes', same.length === 3 && same.every(Boolean), same.join(','));
  }

  /* 7. Tampered object → step 6 fails, DECRYPT_FAILED reported */
  const s4 = await sendFile(L.page, { name: 'notes.md', mime: 'text/markdown', buffer: Buffer.from('# Görüş qeydləri\nSabah 10:00.\n') });
  await fetch(`${HOOK}/tamper/${s4.id}`);
  await R.page.goto(`${APP}/t/${s4.id}`);
  await R.page.getByRole('button', { name: 'Open securely' }).click();
  await R.page.getByText(/Verification failed at step 6/).waitFor({ timeout: 30000 });
  await shot(R.page, 'rauf-06-tampered-step6');
  const log = JSON.parse(await (await fetch(`${HOOK}/log`)).text());
  ok('tampered ciphertext → step 6 fails, no plaintext, event reported', log.some((l) => l === `POST /transfers/${s4.id}/events`));

  /* 7b. Key transparency (#27): the server hands out a key for a NEW contact that is not in the log */
  const KAMRAN = { sub: '8b3e4d5c-6f70-4b81-8c92-bd4e5f607182', email: 'kamran@seyf.local', name: 'Kamran Hüseynov', roles: [], accessToken: 'harness:8b3e4d5c-6f70-4b81-8c92-bd4e5f607182' };
  const K = await ctxFor(browser, KAMRAN, 'kamran');
  await onboard(K.page, 'kamran');
  await fetch(`${HOOK}/swap-key/${KAMRAN.sub}/unlogged`);
  await L.page.goto(APP + '/send');
  await L.page.getByLabel('Search recipients').fill('kamran');
  await L.page.locator('.result', { hasText: 'kamran@seyf.local' }).click();
  await L.page.getByText(/not in the key transparency log/).waitFor();
  await shot(L.page, 'leyla-05b-unlogged-key-refused');
  ok('first contact with a key missing from the transparency log is refused', (await L.page.locator('.recipient-card').count()) === 0);

  /* 8. Key substitution: server swaps Rauf's key → Leyla is blocked */
  await fetch(`${HOOK}/swap-key/${RAUF.sub}`);
  await L.page.goto(APP + '/send');
  await L.page.getByLabel('Search recipients').fill('rauf');
  await L.page.locator('.result', { hasText: 'rauf@seyf.local' }).click();
  await L.page.getByText(/key has changed/).waitFor();
  await shot(L.page, 'leyla-06-key-changed-dialog');
  await L.page.keyboard.press('Escape');
  ok('changed recipient key → blocked, send disabled', await L.page.getByRole('button', { name: 'Encrypt and send' }).isDisabled());
  // Rauf's own device notices the swapped key on next sign-in
  await R.page.goto(APP + '/');
  await R.page.getByText(/Your keys do not match/).waitFor();
  await shot(R.page, 'rauf-07-own-key-mismatch');
  ok('own-key pin: server-swapped own key → blocking screen', true);

  /* 9. Sent, revoke dialog, contacts, audit */
  await L.page.goto(APP + '/sent');
  await L.page.getByRole('heading', { name: 'Sent', exact: true }).waitFor();
  await shot(L.page, 'leyla-07-sent');
  await L.page.locator('summary', { hasText: "Server's eye" }).first().click();
  await L.page.locator('.server-eye').first().waitFor();
  ok("server's eye on Sent: recipient ids and counters on the server side; the file name only on the local side",
    /Recipients/.test(await L.page.locator('.server-eye .eye-server').first().innerText()) && /File name/.test(await L.page.locator('.server-eye .eye-local').first().innerText()));
  await shot(L.page, 'leyla-07b-sent-server-eye');
  await L.page.getByRole('button', { name: 'Revoke' }).first().click();
  await L.page.getByText(/will not be able to open/).waitFor();
  await shot(L.page, 'leyla-08-revoke-dialog');
  await L.page.getByRole('button', { name: 'Revoke access' }).click();
  await L.page.getByText('Revoked').first().waitFor();
  ok('revoke via in-app dialog', true);
  await L.page.goto(APP + '/settings/security');
  await L.page.getByText('Your key fingerprint').waitFor();
  const leylaOwnFp = (await L.page.locator('.fp.lg').first().getAttribute('aria-label')).replace(/^Fingerprint /, '');
  await shot(L.page, 'leyla-09a-settings-security');
  await L.page.goto(APP + '/contacts');
  await L.page.locator('tr', { hasText: 'rauf@seyf.local' }).first().waitFor();
  await shot(L.page, 'leyla-09-contacts');

  /* 9b. Fingerprint QR (#30): show one's own as a QR; scan the other's with the (fake) camera */
  {
    const leylaFp = leylaOwnFp;
    // Rauf's own screen would show the same groups that Leyla has pinned for him.
    const raufFp = (await L.page.locator('tr', { hasText: 'rauf@seyf.local' }).locator('.fp').first().getAttribute('aria-label')).replace(/^Fingerprint /, '');
    await L.page.locator('tr', { hasText: 'rauf@seyf.local' }).getByRole('button', { name: 'Verify' }).click();
    await L.page.getByRole('button', { name: 'Show as QR code' }).click();
    const qr = L.page.getByRole('img', { name: 'Your fingerprint as a QR code' });
    await qr.waitFor();
    ok('verify dialog shows your fingerprint as an SVG QR code', (await qr.evaluate((e) => e.tagName.toLowerCase())) === 'svg');
    await shot(L.page, 'leyla-09b-verify-qr');
    // A QR of another account (Leyla's own) must not pass for Rauf.
    writeCam(fpPayload(LEYLA, leylaFp));
    await L.page.getByRole('button', { name: 'Scan their QR code' }).click();
    await L.page.getByText(/belongs to another account/).waitFor({ timeout: 20000 });
    ok("scanning another account's QR is refused; Mark verified stays off", !(await L.page.getByRole('button', { name: 'Mark verified' }).isEnabled()));
    await shot(L.page, 'leyla-09c-verify-qr-wrong-account');
    writeCam(fpPayload(RAUF, raufFp));
    await L.page.getByRole('button', { name: 'Scan their QR code' }).click();
    await L.page.getByText('Every group matches the key pinned on this device.').waitFor({ timeout: 20000 });
    await shot(L.page, 'leyla-09d-verify-qr-match');
    await L.page.getByRole('button', { name: 'Mark verified' }).click();
    await L.page.locator('tr', { hasText: 'rauf@seyf.local' }).getByText('Verified').waitFor();
    ok("scanning Rauf's QR fills every group green and marks him verified", true);
  }
  await L.page.goto(APP + '/audit');
  await L.page.getByRole('button', { name: 'Verify chain' }).click();
  await L.page.getByText(/Chain verified/).waitFor();
  const codes = JSON.parse(await (await fetch(`${HOOK}/wm`)).text());
  await L.page.getByLabel('Watermark code').fill(codes[0]);
  await L.page.getByRole('button', { name: 'Look up' }).click();
  await L.page.getByText('rauf@seyf.local').first().waitFor();
  await shot(L.page, 'leyla-10-audit');
  ok('audit: verify chain + watermark lookup', true);
  await L.page.getByRole('button', { name: 'Anchor now' }).click();
  await L.page.locator('td.anchor-ok', { hasText: 'Matches' }).first().waitFor();
  ok('external anchor written and matching', true);

  /* 9b. Guest link (crypto-spec section 10): no account, link by e-mail, code by another channel */
  {
    await L.page.goto(APP + '/send');
    await L.page.locator('input[type=file]').setInputFiles({ name: 'guest-report.pdf', mimeType: 'application/pdf', buffer: makePdf(['Guest copy', 'For the external auditor']) });
    await L.page.locator('.verdict .strong').filter({ hasText: /^(Sensitive data found|No sensitive data found|Not scanned)$/ }).waitFor({ timeout: 30000 });
    await L.page.locator('.choice:has(input[value="strictly-confidential"])').click();
    await L.page.getByLabel('Guest e-mail').waitFor({ state: 'detached' });
    ok('guest: strictly-confidential offers no guest links', (await L.page.getByText('Strictly confidential does not allow guest links').count()) === 1);
    await L.page.locator('.choice:has(input[value="confidential"])').click();
    await L.page.getByLabel('Guest e-mail').fill('not-an-email');
    await L.page.getByRole('button', { name: 'Add guest' }).click();
    await L.page.getByText('Enter one valid e-mail address.').waitFor();
    await L.page.getByLabel('Guest e-mail').fill('auditor@external.test');
    await L.page.getByRole('button', { name: 'Add guest' }).click();
    await L.page.locator('.recipient-card', { hasText: 'auditor@external.test' }).waitFor();
    await shot(L.page, 'leyla-13-send-guest');
    await L.page.getByRole('button', { name: 'Encrypt and send' }).click();
    await L.page.getByText(/Encrypted for 1 guest/).waitFor({ timeout: 30000 });
    const link = (await L.page.locator('.guest-secret .link-box > span:first-child').innerText()).trim();
    const code = (await L.page.locator('.guest-code').innerText()).trim();
    await shot(L.page, 'leyla-14-guest-link-shown-once');
    ok('guest: link carries the secret in the fragment, code shown apart', /^http:\/\/127\.0\.0\.1:5173\/g\/[0-9a-f-]{36}#[A-Za-z0-9_-]{43}$/.test(link) && /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/.test(code), `${link.replace(/#.*/, '#…')} code ${code.length} chars`);
    const mailto = await L.page.getByRole('link', { name: 'E-mail the link' }).getAttribute('href');
    ok('guest: the mailto carries the link but never the code', !!mailto && decodeURIComponent(mailto).includes(link) && !decodeURIComponent(mailto).includes(code));

    // The guest: a fresh browser, no harness user, no account.
    const G = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const gp = await G.newPage();
    gp.on('console', (m) => consoleLog.push({ tag: 'guest', type: m.type(), text: m.text(), url: m.location()?.url ?? '' }));
    gp.on('pageerror', (e) => consoleLog.push({ tag: 'guest', type: 'pageerror', text: String(e) }));
    const sentToServer = [];
    gp.on('request', (r) => sentToServer.push(r.url() + ' ' + (r.postData() ?? '')));
    await gp.goto(link);
    await gp.getByLabel('Access code').waitFor();
    ok('guest: the secret is removed from the address bar', !gp.url().includes('#'), gp.url());
    const wrong = code[0] === '0' ? '1' + code.slice(1) : '0' + code.slice(1);
    await gp.getByLabel('Access code').fill(wrong);
    await gp.getByRole('button', { name: 'Open securely' }).click();
    await gp.getByText(/Wrong access code; 4 attempt\(s\) left/).waitFor();
    await shot(gp, 'guest-01-wrong-code');
    ok('guest: a wrong code is refused with attempts left', true);
    await gp.getByLabel('Access code').fill(code.toLowerCase().replace('-', ''));
    await gp.getByRole('button', { name: 'Open securely' }).click();
    await gp.getByText('Verified and decrypted in this browser').waitFor({ timeout: 30000 });
    await gp.getByText(/1 page · watermarked/).waitFor({ timeout: 30000 });
    await shot(gp, 'guest-02-opened-watermarked');
    ok('guest: right code (typed loosely) opens, verifies and renders watermarked', (await gp.getByRole('button', { name: /^Download/ }).count()) === 0);
    const secret = link.split('#')[1];
    const leaked = sentToServer.filter((x) => x.includes(secret) || x.includes(code) || x.includes(code.replace('-', '')));
    ok('guest: neither the link secret nor the code left the browser', leaked.length === 0, `${sentToServer.length} requests`);
    await G.close();

    await L.page.goto(APP + '/sent');
    await L.page.getByRole('heading', { name: 'Sent', exact: true }).waitFor();
    await L.page.waitForTimeout(800);
    await shot(L.page, 'leyla-15-sent-guest');
    const row = L.page.locator('.recip', { hasText: 'auditor@external.test' });
    await row.getByText(/^1\/\d+ opens/).waitFor();
    ok('guest: Sent shows the guest open; the sender is not listed as recipient', (await L.page.locator('.card', { hasText: 'auditor@external.test' }).locator('.recip', { hasText: 'leyla@seyf.local' }).count()) === 0);
  }

  /* 9c. File request (crypto-spec section 14): someone without an account uploads to Leyla */
  {
    await L.page.goto(APP + '/requests');
    await L.page.getByRole('heading', { name: 'File requests', exact: true }).waitFor();
    await L.page.getByLabel('Label', { exact: true }).selectOption('confidential');
    await L.page.getByLabel('Uploads allowed').fill('2');
    await L.page.getByRole('button', { name: 'Make link' }).click();
    const link = (await L.page.locator('.request-link span').first().innerText()).trim();
    await shot(L.page, 'leyla-16-file-request-link');
    ok('request: link carries fingerprint and secret in the fragment', /^http:\/\/127\.0\.0\.1:5173\/r\/[0-9a-f-]{36}#[A-Za-z0-9_-]{86}$/.test(link), link.replace(/#.*/, '#…'));
    await L.page.reload();
    await L.page.getByRole('button', { name: 'Copy link' }).first().waitFor();
    ok('request: the link is listed again after a reload (derived from keys, not stored)', (await L.page.locator('[data-request]').count()) >= 1);

    const X = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const xp = await X.newPage();
    xp.on('console', (m) => consoleLog.push({ tag: 'external', type: m.type(), text: m.text(), url: m.location()?.url ?? '' }));
    xp.on('pageerror', (e) => consoleLog.push({ tag: 'external', type: 'pageerror', text: String(e) }));
    const sent = [];
    xp.on('request', (r) => sent.push(r.url() + ' ' + (r.postData() ?? '')));
    await xp.goto(link);
    await xp.getByLabel('Your e-mail').waitFor();
    ok('request: the fragment is removed from the address bar', !xp.url().includes('#'), xp.url());
    await xp.getByLabel('Your e-mail').fill('supplier@external.test');
    await xp.getByRole('button', { name: 'Send code' }).click();
    await xp.getByLabel('Code').waitFor();
    const code = (await (await fetch(`${HOOK}/request-code`)).text()).trim();
    const bad = code === '000000' ? '111111' : '000000';
    await xp.getByLabel('Code').fill(bad);
    await xp.getByRole('button', { name: 'Check code' }).click();
    await xp.getByText(/Wrong code; 4 attempt\(s\) left/).waitFor();
    ok('request: a wrong code is refused with attempts left', true);
    await xp.getByLabel('Code').fill(code);
    await xp.getByRole('button', { name: 'Check code' }).click();
    await xp.getByLabel('File').setInputFiles({ name: 'supplier-invoice.pdf', mimeType: 'application/pdf', buffer: makePdf(['Invoice 2026-118', 'IBAN AZ21NABZ00000000137010001944']) });
    await xp.waitForSelector('button:has-text("Encrypt and send"):not([disabled])', { timeout: 30000 });
    await shot(xp, 'external-01-file-picked');
    await xp.getByRole('button', { name: 'Encrypt and send' }).click();
    await xp.getByText('Sent, encrypted').waitFor({ timeout: 30000 });
    await shot(xp, 'external-02-sent');
    const secret = link.split('#')[1];
    ok('request: the link fragment never left the uploader\'s browser', sent.filter((x) => x.includes(secret)).length === 0, `${sent.length} requests`);
    ok('request: only ciphertext reached the object store', !sent.some((x) => x.includes('Invoice 2026-118')));
    await X.close();

    await L.page.goto(APP + '/');
    const inboxRow = L.page.locator('a, .row, li', { hasText: 'supplier@external.test' }).first();
    await inboxRow.waitFor();
    ok('request: the upload is in Leyla\'s inbox as external', (await L.page.getByText(/external, through your file request/).count()) >= 1);
    const tid = JSON.parse(await (await fetch(`${HOOK}/log`)).text()).map((l) => /^POST \/request\/[^/]+\/uploads\/([^/]+)\/complete$/.exec(l)?.[1]).filter(Boolean).pop();
    await L.page.goto(`${APP}/t/${tid}`);
    await L.page.getByRole('button', { name: 'Open securely' }).click();
    await L.page.getByText('Verified and decrypted in this browser').waitFor({ timeout: 30000 });
    await shot(L.page, 'leyla-17-request-upload-opened');
    ok('request: Leyla opens it; the tag and nine checks pass; sender shown as external', (await L.page.getByText('Came through your file request link.', { exact: false }).count()) === 1);
    await L.page.goto(APP + '/sent');
    await L.page.getByRole('heading', { name: 'Sent', exact: true }).waitFor();
    await L.page.waitForTimeout(500);
    ok('request: the upload is not listed in Sent', (await L.page.getByText('supplier@external.test').count()) === 0);
  }

  /* 10. Audit anchor: reload matches, then the server rewrites history → loud banner */
  await L.page.goto(APP + '/settings/security');
  await L.page.getByText(/Audit anchor #\d+ matches/).waitFor();
  ok('audit anchor remembered and matched on reload', true);
  await fetch(`${HOOK}/rewrite-audit`);
  await L.page.goto(APP + '/');
  await L.page.getByText(/audit history changed/).first().waitFor();
  await shot(L.page, 'leyla-11-audit-history-changed');
  ok('rewritten audit history → loud banner', true);
  await L.page.goto(APP + '/audit');
  await L.page.getByText('The log does not match an earlier anchor').waitFor();
  await L.page.locator('td.anchor-bad', { hasText: 'Rewritten' }).first().waitFor();
  await shot(L.page, 'leyla-11b-anchor-rewritten');
  ok('rebuilt history no longer matches the external anchor', true);

  /* 11. Sent page in the (dark-only) Vision UI */
  await L.page.goto(APP + '/sent');
  await L.page.getByRole('heading', { name: 'Sent', exact: true }).waitFor();
  await shot(L.page, 'leyla-12-sent');
} catch (e) {
  ok('script error', false, String(e).slice(0, 400));
} finally {
  await browser.close();
}

const csp = consoleLog.filter((c) => c.tag !== 'nowasm' && !/csp-probe/.test(c.text) && /Content Security Policy|Refused to|Trusted Type|TrustedHTML|TrustedScript/i.test(c.text));
const errors = consoleLog.filter((c) => c.tag !== 'nowasm' && !/csp-probe/.test(c.text) && (c.type === 'error' || c.type === 'pageerror'));
fs.writeFileSync((process.env.SEYF_SHOTS ?? fileURLToPath(new URL('./shots/', import.meta.url))) + 'console.json', JSON.stringify(consoleLog, null, 2));
console.log(`\nconsole messages: ${consoleLog.length}, CSP-related (excluding negative control): ${csp.length}, errors: ${errors.length}`);
for (const c of [...csp, ...errors].slice(0, 20)) console.log(' ', c.tag, c.type, c.text.slice(0, 220));
console.log(`\n${results.filter((r) => r.pass).length}/${results.length} passed`);
