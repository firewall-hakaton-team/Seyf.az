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
  // records, per tab, whether the sign-in page was ever on screen
  await ctx.addInitScript(() => { new MutationObserver(() => { if (document.querySelector('[data-signin]')) sessionStorage.setItem('saw-signin', '1'); }).observe(document, { subtree: true, childList: true }); });
  const hits = async () => JSON.parse(await (await fetch(`${HOOK}/auth-hits`)).text());
  await page.goto(`${APP}/send`);
  // New tab, nobody signed in: one silent check (prompt=none) at the IdP, then the sign-in page.
  await page.getByRole('heading', { name: 'Sign in to Seyf' }).waitFor({ timeout: 20000 });
  const hits0 = await hits();
  ok('signed out: one silent IdP check (prompt=none), then the sign-in page', hits0.length === 1 && hits0[0].prompt === 'none' && new URL(page.url()).pathname === '/send', JSON.stringify(hits0) + ' ' + page.url());
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByText('Create your keys').waitFor({ timeout: 20000 });
  const hits1 = await hits();
  ok('production build: redirect to IdP with code + PKCE S256, scope, client, redirect', hits1.length === 2 && hits1[1].pkce === 'S256' && hits1[1].response_type === 'code' && hits1[1].scope === 'openid profile email' && hits1[1].client_id === 'seyf-web' && hits1[1].redirect_uri === `${APP}/callback` && !hits1[1].prompt, JSON.stringify(hits1[1]));
  ok('callback handled, URL restored to the original path', new URL(page.url()).pathname === '/send', page.url());
  const storage = await page.evaluate(() => JSON.stringify({ ls: { ...localStorage }, ss: { ...sessionStorage } }));
  ok('no tokens in localStorage/sessionStorage after sign-in', !/access_token|id_token|refresh_token|eyJ/.test(storage), storage.slice(0, 160));
  await page.reload(); // this tab signed in before: straight back through SSO, no sign-in screen
  await page.getByText('Create your keys').waitFor({ timeout: 20000 });
  ok('reload without a token goes back through the IdP (tokens are memory-only)', (await hits()).length === 3);
  // onboard quickly so the shell renders, then force a 401
  await page.getByRole('button', { name: 'Create keys' }).click();
  const groups = await page.locator('.code-group b').allTextContents();
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  const labels = await page.locator('.retype .field-label').allTextContents();
  for (let i = 0; i < 3; i++) await page.locator('.retype input').nth(i).fill(groups[Number(labels[i].replace('Group ', '')) - 1]);
  await page.getByRole('button', { name: 'Register my keys' }).click();
  await page.getByRole('heading', { name: 'Files sent to you' }).waitFor();
  // The auth bounce: a new tab while signed in goes straight to the app and never shows the sign-in page.
  const tab = await ctx.newPage();
  await tab.goto(`${APP}/`);
  await tab.getByRole('heading', { name: 'Files sent to you' }).waitFor({ timeout: 20000 });
  const sawTab = await tab.evaluate(() => sessionStorage.getItem('saw-signin'));
  const hitsTab = await hits();
  ok('signed in, new tab: straight to the dashboard, sign-in page never shown', sawTab === null && hitsTab.length === 4 && hitsTab[3].prompt === 'none', `saw=${sawTab} ${JSON.stringify(hitsTab.at(-1))}`);
  // Signing out there: the sign-in page, no silent check, and its button works.
  await tab.getByRole('button', { name: 'Account' }).click();
  await tab.getByRole('menuitem', { name: 'Sign out' }).click();
  await tab.getByRole('heading', { name: 'Sign in to Seyf' }).waitFor({ timeout: 20000 });
  ok('after sign-out: the sign-in page, no silent re-login', (await hits()).length === 4);
  await tab.getByRole('button', { name: 'Sign in', exact: true }).click();
  await tab.getByRole('heading', { name: 'Files sent to you' }).waitFor({ timeout: 20000 });
  ok('the sign-in button works after signing out', (await hits()).length === 5);
  await tab.close();
  await fetch(`${HOOK}/force-401`);
  await page.getByRole('link', { name: 'Sent' }).click();
  await page.getByText('Your session ended').waitFor();
  await page.screenshot({ path: (process.env.SEYF_SHOTS ?? fileURLToPath(new URL('./shots/', import.meta.url))) + 'oidc-401-session-ended.png' });
  await page.getByRole('heading', { name: 'Sent', exact: true }).waitFor({ timeout: 20000 }); // auto re-login (SSO) then unlock again from IndexedDB
  const hits3 = JSON.parse(await (await fetch(`${HOOK}/auth-hits`)).text());
  ok('401 → keys wiped, "session ended", automatic re-login, unlock from this device', hits3.length === 6);
  const csp = con.filter((t) => /Content Security Policy|Refused to|Trusted Type/i.test(t));
  ok('zero CSP / Trusted Types violations on the production auth path', csp.length === 0, csp[0] ?? `${con.length} console messages`);
  console.log(con.slice(0, 10));
} catch (e) { ok('script', false, String(e).slice(0, 300)); }
await browser.close();
console.log(`${out.filter(Boolean).length}/${out.length} passed`);
