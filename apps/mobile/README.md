# Seyf mobile app design

**What this is.** The design of the Seyf mobile app, as a static, no-build prototype. It is the website itself at phone width, with one deliberate change: the **Inbox is split in two pages**. Nothing here changes `apps/web`; this folder is not an npm workspace and is not built, tested or deployed by CI.

**For an AI agent (Claude) reading this repo:** treat `apps/mobile` as the *source of truth for the mobile app's look and flow*. When asked to build the mobile app (React Native/Expo, PWA, or anything else), reproduce these screens one-to-one, reuse the website's tokens and components, and do not invent a new visual language. See [`AGENTS.md`](AGENTS.md) in this folder for the rules.

## Run it

```bash
python3 -m http.server -d apps/mobile 8099    # from the repo root
```

Open <http://localhost:8099/index.html>. On a desktop it shows a 390×844 phone frame; on a phone (≤ 480 px) it redirects to `inbox.html`. Pages can also be opened directly. Hard-reload (Cmd+Shift+R) if an old version shows.

## Screens

| File | Screen (website route) | Notes |
|---|---|---|
| `login.html` | Sign in (`/` signed out) | "Sign in" goes to the inbox; Sign out comes back here |
| `inbox.html` | **Inbox, first half** (`/`) | search + refresh, stat cards (Ready to open, Opens left, …), Quick access tiles, button "Recent files and usage" |
| `recent.html` | **Inbox, second half** | usage donut, "Next to expire", the lanyard rack of recent files, "← Inbox" back button |
| `files.html` | My files (`/drive`) | breadcrumb, search, folder and file table (stacked rows on phones, from the website's own mobile CSS) |
| `sent.html` | Sent (`/sent`) | |
| `send.html` | New transfer (`/send`) | |
| `requests.html` | File requests (`/requests`) | in the dock's "More" sheet |
| `contacts.html` | Contacts & keys (`/contacts`) | in "More" |
| `guardian-requests.html` | Guardian requests (`/guardian-requests`) | in "More" |
| `audit.html` | Audit log (`/audit`) | auditor role only on the real site |
| `open.html` | Open a file (`/t/:id`) | target of quick-access tiles and the rack |
| `install.html` | Get the app (`/install`) | platform cards, "coming soon" |

Not captured: Admin, Approvals, onboarding/recovery screens, guest links, dialogs (new folder, move, rename).

### Why the Inbox is split

On a phone the website's Inbox is one long page with five blocks. Here the first half keeps what you act on (search, figures, quick access); the second half holds the reading material (usage donut, next to expire, the file rack). The dock's active item stays **Inbox** on both.

## Navigation and behaviour

- Bottom **glass dock**: Inbox, My files, Sent, New transfer, and **More** (opens a sheet: File requests, Contacts & keys, Guardian requests, Sign out).
- Top navbar: page title, "Get the app" button (→ `install.html`), bell (→ inbox), **dark/light switch** (moon with glow and light beam; stored in `localStorage` key `seyf-theme`, same as the website), and the profile chip whose popover shows the key fingerprint and Sign out.
- `app.js` (≈60 lines, no dependencies) provides only: theme switch, dock "More" sheet, account popover, tab pills, and the website's entrance animation (navbar blur-in, dock items rising, content fade-up). It respects `prefers-reduced-motion`.
- Everything else is static HTML with **mock data** (demo user "Leyla Məmmədova", demo files). No network, no keys, no crypto. The real app encrypts in the trusted client as described in `docs/crypto-spec.md`; the repo invariants in the root `AGENTS.md` apply to any real implementation.

## Design language (unchanged from the website)

- `styles/app.css` and `styles/skin.css` are **copied unchanged** from `apps/web/src/styles/`. `styles/fonts.css` declares Plus Jakarta Sans (files in `fonts/`). `styles/mobile.css` holds the only additions (`.ib-more` button, `.nt-pop[hidden]`).
- Near-black canvas, one lime accent `#daf43f`, glass cards, tilted lime hero stat card, file glyphs coloured by label (PUB / INT = blue / CONF = amber / TOP = red), clay avatars, lanyard file rack, glowing theme switch.
- Components in use (class names from the website): `nav-tools`, `sidenav` (rendered as the dock on phones), `dock-sheet`, `ib-*` (inbox), `rack`/lanyard, `card`, `btn btn-primary|secondary|ghost`, `table drive-table`, `empty`, `ins-card` (install).

## Regenerating from the website

The pages are DOM snapshots of the real app at 390 px, so they can be refreshed after the website changes:

1. Build the harness (auth bypassed) with local origins and serve it with the mock rig with demo data (see `apps/web/e2e/run.sh`): `SEYF_DEMO=1 node apps/web/e2e/server.mjs <harness-out> <viewer-out>`. Use a fresh rig each time (state is in memory).
2. `CHROME=<chromium path> node apps/mobile/tools/capture.mjs apps/mobile` (needs `playwright`, which the repo already has). It signs in as the demo user, creates keys, visits each route, applies the Inbox split, rewrites links to the static files, and writes the `.html` files. Then re-copy `apps/web/src/styles/{app,skin}.css` and `apps/web/public/{logos,grain.svg,favicon.svg}`.
3. Post-edit by hand if needed: the drive table's empty action cells are removed from `files.html`, and the `index.html` phone-frame page and `app.js` are not generated.

## Next steps (not done)

- A native or PWA implementation of these screens against the real API (the contract is `packages/contracts`; crypto is `packages/crypto`).
- A mobile version of the Drive explorer designed for touch (the table is the website's stacked-row fallback), upload/new-folder sheets, and the transfer open screen with the viewer frame.
- Screens listed under "Not captured".
