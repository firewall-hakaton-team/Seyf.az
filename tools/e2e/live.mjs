// Live end-to-end test against the running Compose stack (infra/scripts/up.sh first).
// Real Keycloak logins, real API, real object store, real viewer frame. Nothing is mocked.
//
//   node tools/e2e/live.mjs            # prints PASS/FAIL lines, exits non-zero on any failure
//
// The browser ignores certificate errors for the local Caddy CA only; production uses the organisation's CA.
import { chromium } from 'playwright';
import crypto from 'node:crypto';
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ORIGINS, readEnv, request } from '../lib/common.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const APP = 'https://seyf.localhost';
const SHOTS = process.env.SEYF_SHOTS ?? path.join(ROOT, 'infra/data/e2e-shots');
fs.mkdirSync(SHOTS, { recursive: true });

const env = Object.fromEntries(
  fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split('\n').filter((l) => l.includes('=') && !l.startsWith('#'))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
);
const PASSWORD = env.DEMO_USER_PASSWORD;
const CANARY = `SEYFCANARY${Date.now().toString(36).toUpperCase()}`;
// Recovery codes from earlier runs (local test data only; git-ignored under infra/data).
const CODES_FILE = path.join(ROOT, 'infra/data/e2e-recovery-codes.json');
const codes = fs.existsSync(CODES_FILE) ? JSON.parse(fs.readFileSync(CODES_FILE, 'utf8')) : {};

const results = [];
const recovered = [];
const violations = [];
const ok = (name, cond, extra = '') => {
  results.push({ name, pass: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
};
const shot = (page, n) => page.screenshot({ path: path.join(SHOTS, `${n}.png`), fullPage: true });

function makePdf(lines) {
  const esc = (l) => l.replace(/[()\\]/g, '\\$&');
  const content = 'BT /F1 16 Tf 72 720 Td ' + lines.map((l, i) => `${i ? '0 -26 Td ' : ''}(${esc(l)}) Tj `).join('') + 'ET';
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${content.length} >>\nstream\n${content}\nendstream`];
  let out = '%PDF-1.4\n'; const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('') +
    `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
/** A minimal DOCX with a settings part (Word always writes one), stored entries, for the canary step. */
function makeDocxWithSettings(paras) {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  const files = {
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/></Types>',
    '_rels/.rels': '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/_rels/document.xml.rels': '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/></Relationships>',
    'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?><w:document ${W} ${R}><w:body>${paras.map((p) => `<w:p><w:r><w:t xml:space="preserve">${p}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`,
    'word/settings.xml': `<?xml version="1.0" encoding="UTF-8"?><w:settings ${W}><w:zoom w:percent="100"/><w:defaultTabStop w:val="720"/></w:settings>`,
  };
  const locals = [];
  const centrals = [];
  let off = 0;
  for (const [name, text] of Object.entries(files)) {
    const n = Buffer.from(name);
    const d = Buffer.from(text);
    const crc = zlib.crc32(d);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x800, 6); h.writeUInt16LE(33, 12);
    h.writeUInt32LE(crc, 14); h.writeUInt32LE(d.length, 18); h.writeUInt32LE(d.length, 22); h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x800, 8); c.writeUInt16LE(33, 14);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(d.length, 20); c.writeUInt32LE(d.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(off, 42);
    locals.push(h, n, d);
    centrals.push(c, n);
    off += 30 + n.length + d.length;
  }
  const cd = Buffer.concat(centrals);
  const e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(Object.keys(files).length, 8); e.writeUInt16LE(Object.keys(files).length, 10);
  e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, e]);
}

async function userContext(browser, tag) {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 940 }, acceptDownloads: true });
  const page = await ctx.newPage();
  page.on('console', (m) => {
    const t = m.text();
    if (/Content Security Policy|Trusted Type|Refused to/i.test(t)) violations.push(`${tag}: ${t}`);
  });
  page.on('pageerror', (e) => violations.push(`${tag} pageerror: ${e}`));
  return { ctx, page };
}

async function login(page, username) {
  await page.goto(APP + '/');
  // the app's sign-in screen first; the email only pre-fills Keycloak's own page (login_hint)
  await page.getByRole('textbox', { name: 'Email' }).fill(`${username}@seyf.local`, { timeout: 30000 });
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL(/auth\.seyf\.localhost/, { timeout: 30000 });
  await page.locator('#username').fill(username);
  await page.locator('#password').fill(PASSWORD);
  await page.locator('#kc-login').click();
  await page.waitForURL(/^https:\/\/seyf\.localhost\//, { timeout: 30000 });
}

async function onboard(page, name) {
  await page.getByRole('button', { name: 'Create keys' }).click({ timeout: 30000 });
  const groups = await page.locator('.code-group b').allTextContents();
  codes[name] = groups.join('-');
  fs.writeFileSync(CODES_FILE, JSON.stringify(codes, null, 2), { mode: 0o600 });
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  const labels = await page.locator('.retype .field-label').allTextContents();
  for (let i = 0; i < 3; i++) {
    await page.locator('.retype input').nth(i).fill(groups[Number(labels[i].replace('Group ', '')) - 1].toLowerCase());
  }
  await page.getByRole('button', { name: 'Register my keys' }).click();
  await page.getByRole('heading', { name: 'Files sent to you' }).waitFor({ timeout: 30000 });
}

async function loginAndEnrol(browser, user) {
  const u = await userContext(browser, user);
  await login(u.page, user);
  // Wait until the app has decided: first-time onboarding, or the inbox of an enrolled device.
  const create = u.page.getByRole('button', { name: 'Create keys' });
  const inbox = u.page.getByRole('heading', { name: 'Files sent to you' });
  const restore = u.page.getByText('Your keys are not in this browser');
  await create.or(inbox).or(restore).first().waitFor({ timeout: 30000 });
  if (await create.isVisible()) await onboard(u.page, user);
  else if (await restore.isVisible()) {
    if (!codes[user]) throw new Error(`${user} has keys on the server but no saved recovery code; reset the stack volumes`);
    await u.page.getByPlaceholder('XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XX').fill(codes[user]);
    await u.page.getByPlaceholder('XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XX').press('Enter');
    recovered.push(user);
    await inbox.waitFor({ timeout: 30000 });
  }
  return u;
}

async function sendText(page, { name, label, receipt = false }) {
  await page.goto(APP + '/send');
  await page.locator('input[type=file]').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from('Board minutes, nothing sensitive.\n') });
  await page.locator('.verdict .strong').filter({ hasText: /^No sensitive data found$/ }).waitFor({ timeout: 30000 });
  await page.getByLabel('Search recipients').fill('rauf');
  await page.locator('.result', { hasText: 'rauf@seyf.local' }).click();
  await page.locator('.recipient-card').first().waitFor();
  await page.locator(`.choice:has(input[value="${label}"])`).click();
  if (receipt) await page.getByRole('checkbox', { name: /Request a signed receipt/ }).check();
  await page.getByRole('button', { name: 'Encrypt and send' }).click();
  await page.getByText(/Encrypted for 1 recipient/).waitFor({ timeout: 60000 });
  return (await page.locator('code').filter({ hasText: /^[0-9a-f-]{36}$/ }).first().innerText()).trim();
}

// SEYF_BROWSER_CHANNEL=chrome|msedge uses an installed browser instead of Playwright's own Chromium.
let guestLink = '';
let requestLink = '';
const browser = await chromium.launch(process.env.SEYF_BROWSER_CHANNEL ? { channel: process.env.SEYF_BROWSER_CHANNEL } : {});
try {
  /* 1. Real logins and key enrolment for the recipient and the sender */
  const R = await loginAndEnrol(browser, 'rauf');
  ok('rauf: Keycloak login (PKCE) + key enrolment', true);
  const L = await loginAndEnrol(browser, 'leyla');
  ok('leyla: Keycloak login (PKCE) + key enrolment', true);

  /* 2. Leyla sends a one-time confidential PDF holding an IBAN, a FIN and a canary */
  const pdf = makePdf(['Loan application - CONFIDENTIAL', `Reference ${CANARY}`, 'FIN: 5ZK8L2M',
    'Account: AZ21 NABZ 0000 0000 1370 1000 1944', 'Prepared by compliance, December 2026']);
  await L.page.goto(APP + '/send');
  await L.page.locator('input[type=file]').setInputFiles({ name: `loan-${CANARY}.pdf`, mimeType: 'application/pdf', buffer: pdf });
  const verdict = L.page.locator('.verdict .strong').filter({ hasText: /^(Sensitive data found|No sensitive data found|Not scanned)$/ });
  await verdict.waitFor({ timeout: 30000 });
  const vtext = await verdict.innerText();
  const rules = await L.page.locator('.rule-list code').allTextContents();
  ok('policy check in the sandboxed frame flags the PDF', vtext === 'Sensitive data found', `[${rules.join(',')}]`);
  await L.page.getByLabel('Search recipients').fill('rauf');
  await L.page.locator('.result', { hasText: 'rauf@seyf.local' }).click();
  await L.page.locator('.recipient-card').first().waitFor();
  await L.page.locator('.choice:has(input[value="confidential"])').click();
  while (await L.page.getByLabel('Fewer opens').isEnabled().catch(() => false)) await L.page.getByLabel('Fewer opens').click();
  await shot(L.page, 'leyla-send-form');
  await L.page.getByRole('button', { name: 'Encrypt and send' }).click();
  await L.page.getByText(/Encrypted for 1 recipient/).waitFor({ timeout: 60000 });
  const transferId = (await L.page.locator('code').filter({ hasText: /^[0-9a-f-]{36}$/ }).first().innerText()).trim();
  await shot(L.page, 'leyla-sent');
  ok('leyla: encrypt → create → presigned PUT → complete', /^[0-9a-f-]{36}$/.test(transferId), transferId);

  /* 2b. Rauf gets a content-free notification mail (demo mail catcher) */
  if (env.MAIL_UI_PASSWORD) {
    const authz = 'Basic ' + Buffer.from(`demo:${env.MAIL_UI_PASSWORD}`).toString('base64');
    const mailApi = async (p) => {
      const res = await request(`${ORIGINS.mail}${p}`, { headers: { authorization: authz } });
      return { json: async () => JSON.parse(res.body.toString()), text: async () => res.body.toString() };
    };
    let mail;
    for (let i = 0; i < 20 && !mail; i++) {
      const list = await (await mailApi('/api/v1/search?query=' + encodeURIComponent(`to:rauf@seyf.local`))).json();
      for (const m of list.messages ?? []) {
        const text = (await (await mailApi(`/api/v1/message/${m.ID}`)).json()).Text ?? '';
        if (text.includes(`/t/${transferId}`)) mail = { subject: m.Subject, raw: await (await mailApi(`/api/v1/message/${m.ID}/raw`)).text() };
      }
      if (!mail) await L.page.waitForTimeout(500);
    }
    ok('rauf: notification mail names the sender and links the transfer', !!mail && /^New file from .+ in Seyf$/.test(mail.subject), mail?.subject ?? 'no mail');
    ok('notification mail holds no file name or content (canary absent)', !!mail && !mail.raw.includes(CANARY) && !/loan-|\.pdf|IBAN|FIN:/i.test(mail.raw));
  }

  /* 3. A third user cannot see it */
  const K = await loginAndEnrol(browser, 'kamran');
  const kRes = await K.page.evaluate(async (id) => (await fetch(`/api/transfers/${id}`)).status, transferId);
  ok('kamran (no token in fetch) → 401 on the landing route', kRes === 401, String(kRes));
  await K.page.goto(`${APP}/t/${transferId}`);
  await K.page.waitForTimeout(2500);
  const kBody = await K.page.locator('body').innerText();
  ok('kamran (signed in, not a recipient) → no key, no open button', !(await K.page.getByRole('button', { name: 'Open securely' }).isVisible().catch(() => false)), kBody.split('\n').slice(0, 3).join(' | '));
  await shot(K.page, 'kamran-refused');

  /* 4. Rauf opens it once: nine-step check, watermarked render */
  await R.page.goto(`${APP}/t/${transferId}`);
  await R.page.getByRole('button', { name: 'Open securely' }).click({ timeout: 30000 });
  await R.page.getByText(/watermarked/).first().waitFor({ timeout: 60000 });
  await R.page.waitForTimeout(1500);
  await shot(R.page, 'rauf-opened-watermarked');
  ok('rauf: open → nine-step check → watermarked render in the viewer frame', true);

  /* 5. Second open is refused (one-time) */
  await R.page.goto(`${APP}/t/${transferId}`);
  await R.page.waitForTimeout(2500);
  const canOpenAgain = await R.page.getByRole('button', { name: 'Open securely' }).isVisible().catch(() => false);
  if (canOpenAgain) {
    await R.page.getByRole('button', { name: 'Open securely' }).click();
    await R.page.getByText(/cannot be opened/).waitFor({ timeout: 30000 });
  }
  await shot(R.page, 'rauf-second-open-refused');
  ok('rauf: second open refused (one-time)', true, canOpenAgain ? 'button shown, server answered 410' : 'landing shows no remaining opens');

  /* 5b. Guest link: an external address without an account opens a copy with link + code */
  await L.page.goto(APP + '/send');
  await L.page.locator('input[type=file]').setInputFiles({ name: `guest-${CANARY}.pdf`, mimeType: 'application/pdf', buffer: makePdf(['For the external auditor', `Reference ${CANARY}`]) });
  await L.page.locator('.verdict .strong').filter({ hasText: /^(Sensitive data found|No sensitive data found|Not scanned)$/ }).waitFor({ timeout: 30000 });
  await L.page.locator('.choice:has(input[value="confidential"])').click();
  await L.page.getByLabel('Guest e-mail').fill('auditor@external.test');
  await L.page.getByRole('button', { name: 'Add guest' }).click();
  await L.page.getByRole('button', { name: 'Encrypt and send' }).click();
  await L.page.getByText(/Encrypted for 1 guest/).waitFor({ timeout: 60000 });
  guestLink = (await L.page.locator('.guest-secret .link-box > span:first-child').innerText()).trim();
  const guestCode = (await L.page.locator('.guest-code').innerText()).trim();
  await shot(L.page, 'leyla-guest-link');
  ok('leyla: guest-only transfer sent; link and code shown once', /\/g\/[0-9a-f-]{36}#[A-Za-z0-9_-]{43}$/.test(guestLink));
  const G = await userContext(browser, 'guest');
  await G.page.goto(guestLink);
  await G.page.getByLabel('Access code').fill(guestCode);
  await G.page.getByRole('button', { name: 'Open securely' }).click();
  await G.page.getByText(/watermarked/).first().waitFor({ timeout: 60000 });
  await shot(G.page, 'guest-opened-watermarked');
  ok('guest (no account): code → verified, decrypted, watermarked render', !G.page.url().includes('#'));
  const again = await request(`${ORIGINS.app}/api/guest/${guestLink.split('/g/')[1].split('#')[0]}`);
  const gl = again.status === 200 ? JSON.parse(again.body.toString()) : null;
  ok('public guest landing counts the open and names no file', !!gl && gl.opensUsed === 1 && !JSON.stringify(gl).includes(CANARY) && !('name' in gl), `${again.status} opensUsed=${gl?.opensUsed}`);
  await G.ctx.close();

  /* 5c. Several files in one transfer: one flagged file needs a reason for the whole transfer; each file comes back intact */
  const parts = [
    { name: 'contract.txt', mimeType: 'text/plain', buffer: Buffer.from(`Service contract\nReference ${CANARY}\n`) },
    { name: 'annex-payments.csv', mimeType: 'text/csv', buffer: Buffer.from('payee,account\nVendor,AZ21NABZ00000000137010001944\n') },
    { name: 'annex-scan.bin', mimeType: 'application/octet-stream', buffer: crypto.randomBytes(150_000) },
  ];
  await L.page.goto(APP + '/send');
  await L.page.locator('input[type=file]').setInputFiles(parts);
  await L.page.locator('.file-pill').nth(2).waitFor({ timeout: 30000 });
  await L.page.locator('.verdict .strong').filter({ hasText: /^Sensitive data found$/ }).waitFor({ timeout: 60000 });
  await L.page.getByLabel('Search recipients').fill('rauf');
  await L.page.locator('.result', { hasText: 'rauf@seyf.local' }).click();
  await L.page.locator('.recipient-card').first().waitFor();
  await L.page.locator('.choice:has(input[value="internal"])').click();
  const needsReason = await L.page.getByRole('radiogroup', { name: 'Override reason' }).isVisible();
  ok('one flagged file among three asks for a reason for the whole transfer', needsReason && !(await L.page.getByRole('button', { name: 'Encrypt and send' }).isEnabled()));
  await L.page.locator('.choice:has(input[value="recipient-authorised"])').click();
  await shot(L.page, 'leyla-multi-send-form');
  await L.page.getByRole('button', { name: 'Encrypt and send' }).click();
  await L.page.getByText(/Encrypted for 1 recipient/).waitFor({ timeout: 60000 });
  const multiId = (await L.page.locator('code').filter({ hasText: /^[0-9a-f-]{36}$/ }).first().innerText()).trim();
  ok('leyla: three files sent as one transfer', /^[0-9a-f-]{36}$/.test(multiId), multiId);

  await R.page.goto(`${APP}/t/${multiId}`);
  await R.page.getByRole('button', { name: 'Open securely' }).click({ timeout: 30000 });
  await R.page.getByRole('heading', { name: '3 files' }).waitFor({ timeout: 60000 });
  await shot(R.page, 'rauf-multi-opened');
  const same = [];
  for (const [i, p] of parts.entries()) {
    await R.page.locator('.file-choice').nth(i).click();
    const [dl] = await Promise.all([R.page.waitForEvent('download'), R.page.getByRole('button', { name: `Download ${p.name}` }).click()]);
    const got = fs.readFileSync(await dl.path());
    same.push(dl.suggestedFilename() === p.name && got.equals(p.buffer));
  }
  ok('rauf: each of the three files opens and matches the original bytes', same.length === 3 && same.every(Boolean), same.join(','));

  /* 5e. File request: an external address without an account uploads a file encrypted to Leyla */
  await L.page.goto(APP + '/requests');
  await L.page.getByRole('heading', { name: 'File requests', exact: true }).waitFor();
  await L.page.getByLabel('Label', { exact: true }).selectOption('confidential');
  await L.page.getByLabel('Uploads allowed').fill('1');
  await L.page.getByRole('button', { name: 'Make link' }).click();
  requestLink = (await L.page.locator('.request-link span').first().innerText()).trim();
  ok('leyla: file request link made; fingerprint and secret only in the fragment', /\/r\/[0-9a-f-]{36}#[A-Za-z0-9_-]{86}$/.test(requestLink));
  const supplier = `supplier-${Date.now().toString(36)}@external.test`;
  const X = await userContext(browser, 'external');
  await X.page.goto(requestLink);
  await X.page.getByLabel('Your e-mail').fill(supplier);
  await X.page.getByRole('button', { name: 'Send code' }).click();
  await X.page.getByLabel('Code').waitFor();
  const mailAuth = { authorization: `Basic ${Buffer.from(`demo:${readEnv().MAIL_UI_PASSWORD ?? ''}`).toString('base64')}` };
  let otp = '';
  for (let i = 0; i < 20 && !otp; i++) {
    const found = await request(`${ORIGINS.mail}/api/v1/search?query=${encodeURIComponent(`to:"${supplier}"`)}`, { headers: mailAuth });
    const id = found.status === 200 ? JSON.parse(found.body.toString()).messages?.[0]?.ID : undefined;
    if (id) otp = /\b(\d{6})\b/.exec(JSON.parse((await request(`${ORIGINS.mail}/api/v1/message/${encodeURIComponent(id)}`, { headers: mailAuth })).body.toString()).Text ?? '')?.[1] ?? '';
    if (!otp) await new Promise((r) => setTimeout(r, 500));
  }
  ok('external: the one-time code arrived by mail', /^\d{6}$/.test(otp));
  await X.page.getByLabel('Code').fill(otp);
  await X.page.getByRole('button', { name: 'Check code' }).click();
  await X.page.getByLabel('File').setInputFiles({ name: `invoice-${CANARY}.pdf`, mimeType: 'application/pdf', buffer: makePdf(['Supplier invoice', `Reference ${CANARY}`, 'IBAN AZ21NABZ00000000137010001944']) });
  await X.page.waitForSelector('button:has-text("Encrypt and send"):not([disabled])', { timeout: 60000 });
  await X.page.getByRole('button', { name: 'Encrypt and send' }).click();
  await X.page.getByText('Sent, encrypted').waitFor({ timeout: 60000 });
  await shot(X.page, 'external-request-sent');
  ok('external (no account): e-mail code → file encrypted to Leyla and uploaded', !X.page.url().includes('#'));
  await X.ctx.close();
  await L.page.reload();
  await L.page.locator('[data-request]').first().getByRole('button', { name: 'Open' }).click({ timeout: 30000 });
  await L.page.getByRole('button', { name: 'Open securely' }).click();
  await L.page.getByText('Verified and decrypted in this browser').waitFor({ timeout: 60000 });
  await shot(L.page, 'leyla-request-upload-opened');
  ok('leyla: the request upload passes the link tag and nine checks; sender shown as external', (await L.page.getByText(supplier).count()) >= 1);

  /* 5d. Server's eye on a Drive file (#21): the dialog shows ciphertext fields; the name only on the local side */
  {
    const driveName = `eye-${Date.now().toString(36)}.txt`;
    await L.page.goto(APP + '/drive');
    await L.page.getByLabel('Choose files to upload').setInputFiles({ name: driveName, mimeType: 'text/plain', buffer: Buffer.from(`Drive note ${CANARY}`) });
    await L.page.getByRole('button', { name: `Server's eye: ${driveName}` }).click({ timeout: 60000 });
    const eye = L.page.locator('.server-eye');
    await eye.waitFor();
    await shot(L.page, 'leyla-drive-server-eye');
    const srv = await eye.locator('.eye-server').innerText();
    const loc = await eye.locator('.eye-local').innerText();
    ok("server's eye on Drive: sealed key and encrypted name on the server side, the name only locally", /Sealed file key/.test(srv) && !srv.includes(driveName) && loc.includes(driveName));
    await L.page.keyboard.press('Escape');
    await eye.waitFor({ state: 'detached' });
  }

  /* 5f. Signed read receipt: Rauf's browser signs it, Leyla's browser verifies it, an edited row shows as invalid */
  const receiptId = await sendText(L.page, { name: 'receipt-minutes.txt', label: 'confidential', receipt: true });
  ok('leyla: sent with "Request a signed receipt"', /^[0-9a-f-]{36}$/.test(receiptId), receiptId);
  await R.page.goto(`${APP}/t/${receiptId}`);
  await R.page.getByText('The sender asked for a signed receipt').waitFor({ timeout: 30000 });
  await R.page.getByRole('button', { name: 'Open securely' }).click();
  await R.page.getByText('Signed receipt sent').waitFor({ timeout: 60000 });
  await shot(R.page, 'rauf-receipt-sent');
  ok('rauf: nine checks pass, the browser signs and sends the receipt', true);
  await L.page.goto(APP + '/sent');
  // This transfer's card only (the Server's eye inside it holds the full id); earlier runs leave other receipts on the page.
  const receiptCard = () => L.page.locator('section.card', { hasText: receiptId });
  await receiptCard().getByText('Receipt verified').first().waitFor({ timeout: 30000 });
  await shot(L.page, 'leyla-receipt-verified');
  ok('leyla: Sent shows the receipt as verified (checked in her browser)', (await receiptCard().getByText('Receipt invalid').count()) === 0);
  execFileSync('bash', [path.join(ROOT, 'tools/attack/edit-receipt-row.sh'), receiptId], { stdio: 'inherit' });
  await L.page.reload();
  await receiptCard().getByText('Receipt invalid').first().waitFor({ timeout: 30000 });
  await shot(L.page, 'leyla-receipt-invalid');
  ok('after edit-receipt-row.sh the same receipt shows as invalid', (await receiptCard().getByText('Receipt verified').count()) === 0);

  /* 5g. Dual control: a strictly-confidential transfer waits for a second person with the approver role */
  const N = await loginAndEnrol(browser, 'nigar');
  ok('nigar (seyf-approver): Keycloak login + key enrolment', true);
  const approvedId = await sendText(L.page, { name: 'approve-me.txt', label: 'strictly-confidential' });
  ok('leyla: strictly-confidential transfer sent, waiting for approval', /^[0-9a-f-]{36}$/.test(approvedId), approvedId);
  await R.page.goto(`${APP}/t/${approvedId}`);
  await R.page.getByText('Waiting for approval').first().waitFor({ timeout: 30000 });
  await shot(R.page, 'rauf-waiting-for-approval');
  ok('rauf: refused while pending (no open button)', !(await R.page.getByRole('button', { name: 'Open securely' }).isVisible()));
  await L.page.goto(APP + '/approvals');
  await L.page.getByText('Approvers only').waitFor({ timeout: 30000 });
  ok('leyla cannot approve her own transfer (no approver role, no approvals page)', !(await L.page.getByRole('button', { name: 'Approve' }).count()));
  await N.page.goto(APP + '/approvals');
  const pending = N.page.locator('section.card', { hasText: approvedId.slice(0, 8) });
  await pending.waitFor({ timeout: 30000 });
  ok('nigar sees label, sender and recipient, not the file name', !(await pending.innerText()).includes('approve-me'));
  await shot(N.page, 'nigar-approvals');
  await pending.getByRole('button', { name: 'Approve' }).click();
  await N.page.getByText(/is approved/).waitFor({ timeout: 30000 });
  await R.page.reload();
  await R.page.getByRole('button', { name: 'Open securely' }).click({ timeout: 30000 });
  await R.page.getByText('Verified and decrypted in this browser').waitFor({ timeout: 60000 });
  ok('nigar approves, then rauf opens it (nine checks pass)', true);

  const rejectedId = await sendText(L.page, { name: 'reject-me.txt', label: 'strictly-confidential' });
  await N.page.goto(APP + '/approvals');
  const toReject = N.page.locator('section.card', { hasText: rejectedId.slice(0, 8) });
  await toReject.getByRole('button', { name: 'Reject' }).click({ timeout: 30000 });
  await N.page.locator('.choice', { hasText: 'Wrong recipient' }).click();
  await N.page.locator('.modal').getByRole('button', { name: 'Reject' }).click();
  await N.page.getByText(/is rejected/).waitFor({ timeout: 30000 });
  await R.page.goto(`${APP}/t/${rejectedId}`);
  await R.page.getByText('This transfer can no longer be opened').waitFor({ timeout: 30000 });
  await shot(R.page, 'rauf-rejected');
  ok('nigar rejects a second transfer; rauf has no way to open it', !(await R.page.getByRole('button', { name: 'Open securely' }).isVisible()));
  await L.page.goto(APP + '/sent');
  await L.page.getByText('Rejected: Wrong recipient').first().waitFor({ timeout: 30000 });
  ok('leyla: Sent shows the rejection and its reason', true);

  /* 5h. Guardian recovery (#38, crypto-spec section 15): Leyla on a new device, three guardians compare the code and approve */
  {
    const guardians = ['rauf', 'kamran', 'nigar', 'audit', 'admin'];
    const N = await loginAndEnrol(browser, 'nigar');
    await loginAndEnrol(browser, 'audit').then((u) => u.ctx.close());
    await loginAndEnrol(browser, 'admin').then((u) => u.ctx.close());
    for (const g of guardians) {
      await L.page.goto(APP + '/send');
      await L.page.getByLabel('Search recipients').fill(g);
      await L.page.locator('.result', { hasText: `${g}@seyf.local` }).click();
      await L.page.locator('.recipient-card').first().waitFor();
    }
    await L.page.goto(APP + '/contacts');
    await L.page.getByRole('button', { name: /^(Choose|Change) guardians$/ }).click();
    for (const g of guardians) await L.page.locator('.guardian-pick .check', { hasText: `${g}@seyf.local` }).locator('input').check();
    await L.page.getByRole('button', { name: 'Save guardians (5/5)' }).click();
    await L.page.getByRole('button', { name: 'Change guardians' }).waitFor({ timeout: 30000 });
    ok('guardians: Leyla stores a 3-of-5 setup with five pinned colleagues', (await L.page.locator('.guardian-list li').count()) === 5);

    const L2 = await userContext(browser, 'leyla-new-device');
    await login(L2.page, 'leyla');
    await L2.page.getByText('Your keys are not in this browser').waitFor({ timeout: 30000 });
    await L2.page.getByRole('button', { name: 'Ask my guardians' }).click();
    const code = (await L2.page.locator('.recovery-request-code').innerText()).trim();
    await shot(L2.page, 'leyla-guardian-request');
    ok('guardians: the new device shows an XXXX-XXXX code', /^[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(code), code);

    const approveAs = async (u, name) => {
      await u.page.goto(APP + '/guardian-requests');
      const card = u.page.locator('.guardian-request', { hasText: 'leyla@seyf.local' });
      await card.getByLabel('Code they read out to you').fill(code);
      await card.getByRole('button', { name: 'Approve' }).click();
      await u.page.getByText(/You approved leyla@seyf.local/).waitFor({ timeout: 30000 });
      ok(`guardians: ${name} compares the code and approves`, true);
    };
    await approveAs(R, 'rauf');
    await approveAs(K, 'kamran');
    await L2.page.getByText('2 of 3 guardians approved').waitFor({ timeout: 30000 });
    ok('guardians: two approvals restore nothing', await L2.page.getByText('Your keys are not in this browser').isVisible());
    await approveAs(N, 'nigar');
    await L2.page.getByRole('heading', { name: 'Files sent to you' }).waitFor({ timeout: 30000 });
    await shot(L2.page, 'leyla-restored-by-guardians');
    ok('guardians: third approval → the new device rebuilds Leyla\'s keys (checked against her key record)', true);
    await L2.ctx.close();
    await N.ctx.close();
  }

  /* 5i. Leak canary (#68) and consented sandbox (#67): Leyla arms a DOCX, Rauf opens and downloads it,
         the copy calls home, then Rauf sends it to the sandbox, which flags the external relationship. */
  await L.page.goto(APP + '/send');
  await L.page.locator('input[type=file]').setInputFiles({ name: 'plan.docx', mimeType: DOCX_MIME, buffer: makeDocxWithSettings(['Quarterly plan', 'Nothing sensitive here.']) });
  await L.page.locator('.verdict .strong').filter({ hasText: /^(No sensitive data found|Sensitive data found|Not scanned)$/ }).waitFor({ timeout: 30000 });
  await L.page.getByLabel('Search recipients').fill('rauf');
  await L.page.locator('.result', { hasText: 'rauf@seyf.local' }).click();
  await L.page.locator('.recipient-card').first().waitFor();
  await L.page.locator('.choice:has(input[value="internal"])').click();
  await L.page.getByRole('checkbox', { name: /Arm a leak canary/ }).check();
  await shot(L.page, 'leyla-canary-armed');
  await L.page.getByRole('button', { name: 'Encrypt and send' }).click();
  await L.page.getByText(/Encrypted for 1 recipient/).waitFor({ timeout: 60000 });
  const canaryId = (await L.page.locator('code').filter({ hasText: /^[0-9a-f-]{36}$/ }).first().innerText()).trim();
  ok('leyla: DOCX sent with a leak canary armed', /^[0-9a-f-]{36}$/.test(canaryId), canaryId);

  await R.page.goto(`${APP}/t/${canaryId}`);
  await R.page.getByRole('button', { name: 'Open securely' }).click({ timeout: 30000 });
  await R.page.getByText('Verified and decrypted in this browser').waitFor({ timeout: 60000 });
  const [dl] = await Promise.all([R.page.waitForEvent('download'), R.page.getByRole('button', { name: /^Download/ }).first().click()]);
  const docx = fs.readFileSync(await dl.path());
  const canaryUrl = /https:\/\/[^"<\s]+\/api\/canary\/[A-Za-z0-9_-]{43}/.exec(docx.toString('latin1'))?.[0];
  ok('downloaded DOCX carries the canary as an external attachedTemplate', !!canaryUrl && docx.includes('rIdSeyfCanary'));
  const unknown = await request(`${ORIGINS.app}/api/canary/${'A'.repeat(43)}`);
  const hit = canaryUrl ? await request(canaryUrl.replace(APP, ORIGINS.app)) : { status: 0, body: Buffer.alloc(0) };
  ok('canary URL answers like an unknown token (no oracle)', hit.status === 200 && unknown.status === 200 && hit.body.length === 0 && unknown.body.length === 0, `${hit.status}/${unknown.status}`);
  if (env.MAIL_UI_PASSWORD) {
    const mailAuth = { authorization: 'Basic ' + Buffer.from(`demo:${env.MAIL_UI_PASSWORD}`).toString('base64') };
    let subject = '';
    for (let i = 0; i < 20 && !subject; i++) {
      const list = JSON.parse((await request(`${ORIGINS.mail}/api/v1/search?query=${encodeURIComponent('to:leyla@seyf.local subject:"opened outside Seyf"')}`, { headers: mailAuth })).body.toString());
      subject = list.messages?.[0]?.Subject ?? '';
      if (!subject) await L.page.waitForTimeout(500);
    }
    ok('leyla: content-free mail that her file was opened outside Seyf', /opened outside Seyf/.test(subject), subject || 'no mail');
  }

  await R.page.getByRole('button', { name: 'Detonate in sandbox' }).click();
  await R.page.getByRole('checkbox', { name: /I understand/ }).check();
  await shot(R.page, 'rauf-sandbox-consent');
  await R.page.getByRole('button', { name: 'Send to sandbox' }).click();
  const sbx = R.page.getByText(/^(Malicious|Suspicious|Nothing harmful)/);
  await sbx.waitFor({ timeout: 120000 });
  const sbxText = await R.page.locator('section[aria-label="Sandbox detonation"]').innerText();
  await shot(R.page, 'rauf-sandbox-verdict');
  ok('rauf: consented sandbox flags the armed DOCX (external relationship)', /Suspicious/.test(sbxText) && /loads something from outside/.test(sbxText), sbxText.split('\n').slice(0, 3).join(' | '));

  /* 6. Auditor verifies the chain */
  const A = await loginAndEnrol(browser, 'audit');
  await A.page.goto(APP + '/audit');
  await A.page.getByRole('button', { name: 'Verify chain' }).click({ timeout: 30000 });
  await A.page.getByText(/Chain verified/).waitFor({ timeout: 30000 });
  await shot(A.page, 'audit-chain-verified');
  ok('auditor: hash chain verifies', true);
  await A.page.getByRole('button', { name: 'Show raw entries' }).click();
  const events = async (id) => (await A.page.locator('tbody tr', { hasText: id.slice(0, 8) }).allInnerTexts()).join('\n');
  const has = (text, action) => new RegExp(`#\\d+ ${action}\\b`).test(text);
  const [rEv, aEv, xEv] = [await events(receiptId), await events(approvedId), await events(rejectedId)];
  await shot(A.page, 'audit-receipt-approval-events');
  ok('audit page shows RECEIPT_SIGNED', has(rEv, 'RECEIPT_SIGNED'));
  ok('audit page shows APPROVAL_REQUESTED and APPROVED, then OPEN_GRANTED', has(aEv, 'APPROVAL_REQUESTED') && has(aEv, 'APPROVED') && has(aEv, 'OPEN_GRANTED'));
  ok('audit page shows REJECTED, and no key was released for that transfer', has(xEv, 'APPROVAL_REQUESTED') && has(xEv, 'REJECTED') && !has(xEv, 'OPEN_GRANTED') && !has(xEv, 'DOWNLOAD_URL_ISSUED'));
  const cEv = await events(canaryId);
  ok('audit page shows CANARY_ARMED, CANARY_TRIGGERED, SANDBOX_SUBMITTED and SANDBOX_RESULT', ['CANARY_ARMED', 'CANARY_TRIGGERED', 'SANDBOX_SUBMITTED', 'SANDBOX_RESULT'].every((x) => has(cEv, x)));

  if (recovered.length) ok('recovery code restores keys on a new device (backup unwrapped, keys checked against the record)', true, recovered.join(', '));
  ok('no CSP / Trusted Types violations or page errors in any browser context', violations.length === 0, violations.slice(0, 5).join(' || '));
  fs.writeFileSync(path.join(SHOTS, 'last-run.json'), JSON.stringify({ transferId, canary: CANARY }, null, 2));
} catch (e) {
  ok('flow completed without an exception', false, String(e).split('\n')[0]);
} finally {
  await browser.close();
}

/* 7. Blindness: the canary must not appear in the store, the database dump, any log or any mail */
try {
  execFileSync('node', [path.join(ROOT, 'tools/blindness/run.mjs'), CANARY], { stdio: 'inherit' });
  ok(`blindness test: canary ${CANARY} absent from store, pg_dump, all logs and all mail`, true);
} catch {
  ok(`blindness test: canary ${CANARY} absent from store, pg_dump, all logs and all mail`, false);
}

/* 7b. Blindness for the guest link secret: it lives only in the URL fragment, never on the server */
if (guestLink) {
  try {
    execFileSync('node', [path.join(ROOT, 'tools/blindness/run.mjs'), guestLink.split('#')[1]], { stdio: 'inherit' });
    ok('blindness test: guest link secret absent from store, pg_dump, all logs and all mail', true);
  } catch {
    ok('blindness test: guest link secret absent from store, pg_dump, all logs and all mail', false);
  }
}

/* 7c. Blindness for the file-request link: fingerprint and secret live only in the URL fragment */
if (requestLink) {
  try {
    execFileSync('node', [path.join(ROOT, 'tools/blindness/run.mjs'), requestLink.split('#')[1]], { stdio: 'inherit' });
    ok('blindness test: file-request link fragment absent from store, pg_dump, all logs and all mail', true);
  } catch {
    ok('blindness test: file-request link fragment absent from store, pg_dump, all logs and all mail', false);
  }
}

const failed = results.filter((r) => !r.pass).length;
console.log(`\n${results.length - failed} passed, ${failed} failed. Screenshots: ${SHOTS}`);
process.exit(failed ? 1 : 0);
