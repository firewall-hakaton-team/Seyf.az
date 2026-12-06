import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
const APP = 'http://127.0.0.1:5173', HOOK = 'http://127.0.0.1:5178';
const out = []; const con = [];
const ok = (n, c, e = '') => { out.push(c); console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${e ? '  — ' + e : ''}`); };
const browser = await chromium.launch(process.env.SEYF_BROWSER_CHANNEL ? { channel: process.env.SEYF_BROWSER_CHANNEL } : {});
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 940 } });
  const page = await ctx.newPage();
  page.on('console', (m) => con.push(m.text()));
  page.on('pageerror', (e) => con.push('pageerror ' + e));
  await page.goto(`${APP}/send`);
  // No token: the sign-in screen comes first; nothing has gone to the IdP yet.
  await page.getByRole('heading', { name: 'Welcome back!' }).waitFor({ timeout: 20000 });
  const hits0 = JSON.parse(await (await fetch(`${HOOK}/auth-hits`)).text());
  ok('production build: sign-in screen first, no IdP request before a click', hits0.length === 0, JSON.stringify(hits0));
  await page.getByRole('button', { name: 'Continue with company SSO' }).click();
  await page.getByText('Create your keys').waitFor({ timeout: 20000 });
  const hits = JSON.parse(await (await fetch(`${HOOK}/auth-hits`)).text());
  ok('production build: redirect to IdP with code + PKCE S256, scope, client, redirect', hits.length === 1 && hits[0].pkce === 'S256' && hits[0].response_type === 'code' && hits[0].scope === 'openid profile email' && hits[0].client_id === 'seyf-web' && hits[0].redirect_uri === `${APP}/callback`, JSON.stringify(hits[0]));
  ok('callback handled, URL restored to the original path', new URL(page.url()).pathname === '/send', page.url());
  const storage = await page.evaluate(() => JSON.stringify({ ls: { ...localStorage }, ss: { ...sessionStorage } }));
  ok('no tokens in localStorage/sessionStorage after sign-in', !/access_token|id_token|refresh_token|eyJ/.test(storage), storage.slice(0, 160));
  await page.reload();
  await page.getByRole('button', { name: 'Continue with company SSO' }).click({ timeout: 20000 });
  await page.getByText('Create your keys').waitFor({ timeout: 20000 });
  const hits2 = JSON.parse(await (await fetch(`${HOOK}/auth-hits`)).text());
  ok('reload without a token goes back through the IdP (tokens are memory-only)', hits2.length === 2);
  // onboard quickly so the shell renders, then force a 401
  await page.getByRole('button', { name: 'Create keys' }).click();
  const groups = await page.locator('.code-group b').allTextContents();
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  const labels = await page.locator('.retype .field-label').allTextContents();
  for (let i = 0; i < 3; i++) await page.locator('.retype input').nth(i).fill(groups[Number(labels[i].replace('Group ', '')) - 1]);
  await page.getByRole('button', { name: 'Register my keys' }).click();
  await page.getByRole('heading', { name: 'Files sent to you' }).waitFor();
  await fetch(`${HOOK}/force-401`);
  await page.getByRole('link', { name: 'Sent' }).click();
  await page.getByText('Your session ended').waitFor();
  await page.screenshot({ path: (process.env.SEYF_SHOTS ?? fileURLToPath(new URL('./shots/', import.meta.url))) + 'oidc-401-session-ended.png' });
  await page.getByRole('heading', { name: 'Sent', exact: true }).waitFor({ timeout: 20000 }); // auto re-login (SSO) then unlock again from IndexedDB
  const hits3 = JSON.parse(await (await fetch(`${HOOK}/auth-hits`)).text());
  ok('401 → keys wiped, "session ended", automatic re-login, unlock from this device', hits3.length === 3);
  const csp = con.filter((t) => /Content Security Policy|Refused to|Trusted Type/i.test(t));
  ok('zero CSP / Trusted Types violations on the production auth path', csp.length === 0, csp[0] ?? `${con.length} console messages`);
  console.log(con.slice(0, 10));
} catch (e) { ok('script', false, String(e).slice(0, 300)); }
await browser.close();
console.log(`${out.filter(Boolean).length}/${out.length} passed`);
