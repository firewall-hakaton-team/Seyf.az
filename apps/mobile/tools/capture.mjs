// Regenerates the static pages of apps/mobile from the running harness build of apps/web (see ../README.md, "Regenerating").
// Usage: CHROME=<path to chromium> node apps/mobile/tools/capture.mjs apps/mobile   (harness rig on http://127.0.0.1:5173, SEYF_DEMO=1, fresh state)
import { chromium } from 'playwright';
import fs from 'node:fs';
const out = process.argv[2];
const b = await chromium.launch({ executablePath: process.env.CHROME });
const page = await (await b.newContext({ viewport: { width: 390, height: 844 } })).newPage();
await page.addInitScript(() => sessionStorage.setItem('seyf-harness-user', JSON.stringify({})));
await page.goto('http://127.0.0.1:5173/');
await page.getByRole('button', { name: 'Create keys' }).click();
const groups = await page.locator('.code-group b').allTextContents();
await page.getByRole('checkbox').check();
await page.getByRole('button', { name: 'Continue' }).click();
const labels = await page.locator('.retype .field-label').allTextContents();
for (let i = 0; i < 3; i++) await page.locator('.retype input').nth(i).fill(groups[Number(labels[i].replace('Group ', '')) - 1].toLowerCase());
await page.getByRole('button', { name: 'Register my keys' }).click();
await page.waitForSelector('.app');
const go = async (r) => { await page.evaluate((r) => { history.pushState({}, '', r); dispatchEvent(new PopStateEvent('popstate')); }, r); await page.waitForTimeout(3200); };
const MAP = { '/': 'index.html', '/drive': 'files.html', '/sent': 'sent.html', '/send': 'send.html', '/install': 'install.html', '/requests': '#', '/contacts': '#', '/guardian-requests': '#' };
/* run in page: clean + rewrite a clone of .app, return html */
const grab = (mod) => page.evaluate((mod) => {
  const el = document.querySelector('.app').cloneNode(true);
  el.querySelectorAll('dialog').forEach((d) => d.remove());
  const M = { '/': 'index.html', '/drive': 'files.html', '/sent': 'sent.html', '/send': 'send.html', '/install': 'install.html', '/requests': 'requests.html', '/contacts': 'contacts.html', '/guardian-requests': 'guardian-requests.html', '/audit': 'audit.html' };
  el.querySelectorAll('a[href]').forEach((a) => { const h = a.getAttribute('href'); a.setAttribute('href', M[h] ?? (h.startsWith('/t/') ? 'open.html' : '#')); });
  el.querySelectorAll('img[src^="/"]').forEach((i) => i.setAttribute('src', i.getAttribute('src').slice(1)));
  el.querySelectorAll('a[href^="/t/"]').forEach((a) => a.setAttribute('href', 'open.html'));
  const prof = el.querySelector('.nt-profile');
  if (prof && !prof.querySelector('.nt-pop')) {
    const fp = prof.querySelector('.nt-me').getAttribute('title').replace('Your key fingerprint: ', '');
    const pop = document.createElement('div'); pop.className = 'nt-pop'; pop.id = 'nt-pop'; pop.setAttribute('role', 'group'); pop.setAttribute('aria-label', 'Account'); pop.hidden = true;
    const a = document.createElement('div'); a.className = 'nt-pop-fp'; const sp = document.createElement('span'); sp.textContent = 'Key fingerprint'; const b = document.createElement('b'); b.className = 'mono'; b.textContent = fp; a.append(sp, b);
    const out = document.createElement('a'); out.href = 'login.html'; out.className = 'nt-pop-row'; out.textContent = 'Sign out';
    pop.append(a, out); prof.appendChild(pop);
  }
  el.querySelectorAll('.sheet-out').forEach((x) => { const l = document.createElement('a'); l.href = 'login.html'; l.className = x.className; while (x.firstChild) l.appendChild(x.firstChild); x.replaceWith(l); });
  return mod ? new Function('el', mod)(el) ?? el.outerHTML : el.outerHTML;
}, mod);
const pages = {};
await go('/');
pages.index = await grab(`
  const g = el.querySelector('.ib-grid'); g.querySelector('.ib-side')?.remove(); g.querySelector('.ib-recent')?.remove();
  const more = document.createElement('a'); more.href = 'recent.html'; more.className = 'btn btn-secondary ib-more'; more.textContent = 'Recent files and usage';
  g.appendChild(more); return el.outerHTML;`);
pages.recent = await grab(`
  el.querySelector('.ib-search')?.remove(); const g = el.querySelector('.ib-grid'); g.querySelector('.ib-cards')?.remove(); g.querySelector('.ib-quickwrap')?.remove();
  el.querySelector('.crumb-title').textContent = 'Recent files';
  const back = document.createElement('a'); back.href = 'index.html'; back.className = 'btn btn-ghost btn-sm ib-more'; back.textContent = '← Inbox';
  el.querySelector('.ib').prepend(back); return el.outerHTML;`);
await go('/sent'); pages.sent = await grab();
await go('/send'); pages.send = await grab();
await go('/install'); pages.install = await grab();
await go('/requests'); pages.requests = await grab();
await go('/contacts'); pages.contacts = await grab();
await go('/guardian-requests'); pages['guardian-requests'] = await grab();
await go('/audit'); pages.audit = await grab();
await go('/');
const tid = await page.evaluate(() => document.querySelector('a[href^="/t/"]')?.getAttribute('href'));
await go(tid); pages.open = await grab();
await go('/drive');
const T = (n, k, size, type, when, dir) => `<tr><td class="check-cell"><input type="checkbox" aria-label="Select ${n}"></td><td class="name-cell"><div class="row"><button type="button" class="drive-name${dir ? ' dir' : ''}">${dir ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path></svg>' : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"></path><path d="M14 3v5h5"></path></svg>'}<span class="ellipsis">${n}</span></button></div></td><td class="num nowrap">${size}</td><td class="nowrap muted">${type}</td><td class="nowrap muted">${when}</td><td><div class="row-actions"></div></td></tr>`;
const rows = [['Contracts', '', 'Folder', '12 Nov 2026, 10:42', 1], ['Finance', '', 'Folder', '3 Nov 2026, 16:05', 1], ['Design', '', 'Folder', '28 Oct 2026, 09:12', 1], ['Q3 budget.xlsx', '2.4 MB', 'Spreadsheet', '30 Nov 2026, 14:20'], ['Contract draft.pdf', '860 KB', 'PDF', '29 Nov 2026, 11:03'], ['Onboarding deck.pptx', '14 MB', 'Presentation', '21 Nov 2026, 17:48'], ['Press kit.zip', '48 MB', 'Archive', '9 Nov 2026, 08:30']].map(([n, s, t, w, d]) => T(n, 0, s, t, w, d)).join('');
const table = `<div class="table-wrap"><table class="table drive-table"><thead><tr><th class="check-cell"><input type="checkbox" aria-label="Select all"></th><th><button type="button" class="sort-btn">Name</button></th><th><button type="button" class="sort-btn">Size</button></th><th><button type="button" class="sort-btn">Type</button></th><th><button type="button" class="sort-btn">Modified</button></th><th><span class="sr-only">Actions</span></th></tr></thead><tbody>${rows}</tbody></table></div>`;
pages.files = (await grab()).replace(/<div class="empty"[\s\S]*?<\/div><\/section>/, () => table + '</section>');
const head = (t) => `<!doctype html>
<html lang="en" data-theme="dark">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="color-scheme" content="dark light" />
    <meta name="theme-color" content="#050505" />
    <link rel="icon" href="favicon.svg" type="image/svg+xml" />
    <title>Seyf — ${t}</title>
    <link rel="stylesheet" href="styles/fonts.css" />
    <link rel="stylesheet" href="styles/app.css" />
    <link rel="stylesheet" href="styles/skin.css" />
    <link rel="stylesheet" href="styles/mobile.css" />
    <script src="app.js"></script>
  </head>
  <body>
    <div id="root">`;
const titles = { requests: 'File requests', contacts: 'Contacts & keys', 'guardian-requests': 'Guardian requests', audit: 'Audit log', open: 'Open file', index: 'Inbox', recent: 'Recent files', files: 'My files', sent: 'Sent', send: 'New transfer', install: 'Get the app' };
/* sign-in screen (before auth) */
const lp = await (await b.newContext({ viewport: { width: 390, height: 844 } })).newPage();
await lp.goto('http://127.0.0.1:5173/'); await lp.waitForTimeout(2500);
let login = await lp.evaluate(() => document.querySelector('#root').innerHTML);
fs.writeFileSync(`${out}/login.html`, head('Sign in') + login.replace(/ href="\/[^"]*"/g, ' href="#"').replace('type="submit"', 'type="button" onclick="location.href=\'inbox.html\'"') + '</div>\n  </body>\n</html>\n');
for (const [k, h] of Object.entries(pages)) fs.writeFileSync(`${out}/${k === 'index' ? 'inbox' : k}.html`, head(titles[k]) + h + '</div>\n  </body>\n</html>\n');
await b.close();
