// Screenshots for design review (PR before/after). Test rig only: runs against the harness build served by
// e2e/server.mjs with SEYF_DEMO=1 (seeded list data, no real accounts, no identity provider).
//   SEYF_DEMO=1 node apps/web/e2e/server.mjs <web-harness-dir> <viewer-dir> &
//   node apps/web/e2e/design-shots.mjs <out-dir>
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const OUT = path.resolve(process.argv[2] ?? 'design-shots');
fs.mkdirSync(OUT, { recursive: true });
const APP = 'http://127.0.0.1:5173';
const LEYLA = { sub: '6f1c2b3a-4d5e-4f60-8a71-9b2c3d4e5f60', email: 'leyla@seyf.local', name: 'Leyla Məmmədova', roles: ['seyf-auditor'], accessToken: 'harness:6f1c2b3a-4d5e-4f60-8a71-9b2c3d4e5f60' };
const RAUF = { sub: '7a2d3c4b-5e6f-4a70-9b81-ac3d4e5f6071', email: 'rauf@seyf.local', name: 'Rauf Əliyev', roles: [], accessToken: 'harness:7a2d3c4b-5e6f-4a70-9b81-ac3d4e5f6071' };
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

const shot = async (page, name, full = true) => {
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: full });
  console.log(name);
};

async function ctxFor(browser, user, viewport = DESKTOP) {
  const ctx = await browser.newContext({ viewport, reducedMotion: 'reduce' });
  if (user) await ctx.addInitScript((u) => { try { sessionStorage.setItem('seyf-harness-user', JSON.stringify(u)); } catch {} }, user);
  return ctx;
}

async function onboard(page) {
  await page.goto(APP + '/');
  await page.getByRole('button', { name: 'Create keys' }).click();
  const groups = await page.locator('.code-group b').allTextContents();
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  const labels = await page.locator('.retype .field-label').allTextContents();
  for (let i = 0; i < 3; i++) await page.locator('.retype input').nth(i).fill(groups[Number(labels[i].replace('Group ', '')) - 1].toLowerCase());
  await page.getByRole('button', { name: 'Register my keys' }).click();
  await page.getByRole('navigation', { name: 'Main' }).waitFor({ timeout: 30000 });
}

const browser = await chromium.launch();
try {
  // 1. Signed out: the login page.
  {
    const ctx = await ctxFor(browser, null);
    const page = await ctx.newPage();
    await page.goto(APP + '/');
    await page.waitForTimeout(1500);
    await shot(page, '01-login', false);
    await ctx.close();
  }
  // Rauf needs keys to be a recipient.
  {
    const ctx = await ctxFor(browser, RAUF);
    await onboard(await ctx.newPage());
    await ctx.close();
  }
  const ctx = await ctxFor(browser, LEYLA);
  const page = await ctx.newPage();
  await onboard(page);
  await shot(page, '02-dashboard');

  // 2. My files: empty first, then with files.
  await page.goto(APP + '/drive');
  await page.waitForTimeout(1200);
  await shot(page, '07-empty-state');
  const fileInput = page.locator('input[type=file]').first();
  await fileInput.setInputFiles([
    { name: 'Quarterly board report — final version for review (signed copy) 2026.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n% demo\n') },
    { name: 'Budget 2027.xlsx', mimeType: 'application/octet-stream', buffer: Buffer.alloc(48_000, 1) },
    { name: 'Notes.md', mimeType: 'text/markdown', buffer: Buffer.from('# Notes\n') },
  ]);
  await page.waitForTimeout(2500);
  await shot(page, '03-my-files');

  // 3. New transfer with a long file name, a recipient and several guests.
  await page.goto(APP + '/send');
  await page.locator('input[type=file]').first().setInputFiles([
    { name: 'Müştəri müqaviləsi — Azərbaycan Respublikası Mərkəzi Bankı ilə əməkdaşlıq haqqında yekun razılaşma (imzalı).pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n% demo contract\n') },
    { name: 'Appendix A.txt', mimeType: 'text/plain', buffer: Buffer.from('appendix') },
  ]);
  await page.getByLabel('Search recipients').fill('rauf');
  await page.locator('.result', { hasText: 'rauf@seyf.local' }).click();
  for (const g of ['first.long-name.external-auditor@partner-company-international.example', 'legal@outside-counsel.example', 'ceo.office@holding.example']) {
    await page.getByLabel('Guest e-mail').fill(g);
    await page.getByRole('button', { name: 'Add guest' }).click();
  }
  await page.waitForTimeout(2500);
  await shot(page, '04-new-transfer');
  const custom = page.getByRole('radio', { name: 'Custom' });
  if (await custom.count()) {
    await custom.check();
    await page.waitForTimeout(300);
    const exp = page.locator('[data-shot="expiry"]');
    await exp.screenshot({ path: path.join(OUT, '05-expires-custom.png') });
    console.log('05-expires-custom');
  } else {
    const exp = page.locator('.field', { hasText: 'Expires after' }).first();
    await exp.screenshot({ path: path.join(OUT, '05-expires-before.png') });
    console.log('05-expires-before');
  }
  const summary = page.locator('[data-shot="summary"], aside.sticky-side').first();
  await summary.screenshot({ path: path.join(OUT, '06-summary.png') });
  console.log('06-summary');

  // 4. Security details: Settings → Security after the redesign, Contacts before it.
  await page.goto(APP + '/settings/security');
  await page.waitForTimeout(1200);
  if (!(await page.getByRole('heading', { name: /security/i }).count())) await page.goto(APP + '/contacts');
  await page.waitForTimeout(1200);
  await shot(page, '08-security');

  // 5. Phone width (same tab, so the keys in this browser stay).
  await page.setViewportSize(PHONE);
  for (const [route, name] of [['/', '09-mobile-dashboard'], ['/send', '10-mobile-send'], ['/drive', '11-mobile-files']]) {
    await page.goto(APP + route);
    await page.waitForTimeout(2000);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    console.log(`${name} horizontal overflow: ${over}px`);
    await shot(page, name);
  }
  if (await page.getByRole('button', { name: 'Menu' }).count()) {
    await page.getByRole('button', { name: 'Menu' }).click();
    await page.waitForTimeout(400);
    await shot(page, '12-mobile-menu', false);
  }
  // 6. Account menu, desktop.
  await page.setViewportSize(DESKTOP);
  await page.goto(APP + '/');
  await page.getByRole('navigation', { name: 'Main' }).waitFor();
  if (await page.getByRole('button', { name: 'Account' }).count()) {
    await page.getByRole('button', { name: 'Account' }).click();
    await page.waitForTimeout(300);
    await shot(page, '13-account-menu', false);
  }
  // 7. Dark theme, for the record.
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(APP + '/send');
  await page.waitForTimeout(1500);
  await shot(page, '14-dark-new-transfer', false);
} finally {
  await browser.close();
}
