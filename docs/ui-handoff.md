# UI handoff: Vision look, components, landing, demo data

Read this before touching `apps/web/src` styling or `landing/`. It explains what the current UI is made of, what is allowed, and how to see it with data. Written for the next human or AI contributor.

## Look

- Black and lime ("Vision UI"). Tokens are CSS variables in `apps/web/src/styles/skin.css` (`--bg #050505`, `--accent #daf43f`, `--accent-ink #0d1002`, `--text #f4f4f2`, glass gradients `--v-card`, `--v-inner`, `--v-side`, `--v-tile`). `skin.css` loads after `app.css` and wins. Use the variables, never new hex values.
- Do not restyle with a default "Claude design" look. Match the Figma Vision file (key `Xm9KOXFJB3tdRLUlsJl9id`), recoloured to lime on black.
- Landing (`landing/index.html`) uses the same palette. Its hero footage is hosted and orange, so a CSS filter (`hue-rotate(48deg) saturate(1.2) brightness(1.12)` on `.loop-v,.dive-v,.ret-v,.crt-bg`) shifts it to lime. Replace the footage later instead of keeping the filter if you can.

## Hard constraints (security, do not break)

- CSP `style-src 'self'` and Trusted Types: no `style=` attributes, no `<style>` tags, no `innerHTML`. Use classes, SVG attributes, CSSOM, WAAPI or `motion/react` (it writes through CSSOM).
- Animate `transform` and `opacity` only; honour `prefers-reduced-motion`; gate hover motion with `(hover: hover) and (pointer: fine)`.
- UI changes must not touch crypto, auth or API code paths. Security controls must not noticeably lower availability.

## Components (apps/web/src/components)

| File | What |
|---|---|
| `bento.tsx` | `InboxFigures`: asymmetric bento on the Inbox. Hero tile lists the next 3 files by expiry (links to `/t/:id`), a sparkline tile, 7 "opens left" chips, a two-ring tile. Tiles are `.card` so `reveal.ts` animates them; numbers use `CountUp`. |
| `DropZone.tsx` | Reusable drag-to-upload (marching dashed rim, lime on drag-over). Caller owns the hidden `<input>`. Used in `Send.tsx`. Candidates: `RequestUpload.tsx`, Drive. |
| `AppDownload.tsx` | "Get the app" glass button and panel (`motion/react`). Builds are not published: entries are listed with "Coming soon" and no `href`. |
| `feedback.tsx` | Drawn ticks, inline validation fields, copy feedback, progress button, skeleton rows. CSS lives in `skin.css`. |
| `Shell.tsx` | Layout. On mobile (max-width 760px) the sidebar becomes a bottom glass dock; the active item is a lime pill that slides between items (`layoutId="dock-pill"`, spring). |
| `pages/SignIn.tsx` | Sign-in screen from the Figma "Sign in" frames: email, Sign in, company SSO, restore with a code; split layout on desktop. **The app never handles a password.** Both buttons start the OIDC redirect (Keycloak asks for the password); the email only becomes `login_hint`. "Restore with a code" signs in and returns to `/recover`. A Figma password field and "keep me signed in" toggle were left out on purpose (a password in the SPA would need the password grant; tokens are memory-only). To get the password form in this design, theme Keycloak's login page instead (`infra/keycloak`). |
| `ui.tsx` | Shared primitives (`Badge`, `Countdown`, `Link`, `initials`, `StatCard` still used by Admin). |
| `rack.tsx` | `FileRack`: the Inbox file list as badges clipped to a wire (after an ID-badge board). Pointing at or focusing a card turns it over (sender, email, label, received, expiry, opens left); a click opens the file. Touch screens do not flip: the front shows sender and time left. Stats moved to the Inbox "Overview" tab. |
| `reveal.ts` | Entrance animation for `.card`, `.page-head` and `[data-count]` count-up. |

History worth knowing: a "bubble / liquid glass" dock was tried and reverted at the owner's request; only the sliding pill transition was kept. Do not reintroduce SVG-filter glass on the dock.

## See it with demo data

The real app needs Keycloak, which is not running locally, and the repo has no demo users or passwords (invariant 10). Use the browser test rig; it is test tooling only, there is no demo mode in any app build (invariant 9).

```bash
cd apps/web
npx vite build --mode harness --outDir /tmp/seyf-ui/web --emptyOutDir
(cd ../viewer && npx vite build --outDir /tmp/seyf-ui/viewer --emptyOutDir)
SEYF_DEMO=1 node e2e/server.mjs /tmp/seyf-ui/web /tmp/seyf-ui/viewer   # http://127.0.0.1:5173
```

- `SEYF_DEMO=1` seeds `seedDemo()` in `apps/web/e2e/server.mjs`: 10 inbox transfers to Leyla, 5 sent, 4 file requests. Seeded transfers have no ciphertext: they show in lists but cannot be opened.
- The sign-in screen shows first. Click Sign in: in the harness build `signIn()` just marks the tab as signed in (`sessionStorage seyf-harness-user`) and reloads; there is no password. Equivalent by hand: In the page, run `sessionStorage.setItem('seyf-harness-user', JSON.stringify({sub:'6f1c2b3a-4d5e-4f60-8a71-9b2c3d4e5f60', accessToken:'harness:6f1c2b3a-4d5e-4f60-8a71-9b2c3d4e5f60'}))` and reload. This is Leyla Məmmədova, `leyla@seyf.local`.
- The rig keeps state in memory. After a restart, create keys again on first load (onboarding shows a throwaway recovery code). If the browser still holds keys from an earlier run you get "keys do not match"; clear that origin's IndexedDB and localStorage, then onboard again.
- Landing: serve `landing/` statically (any static server). Its "Daxil ol" links to `http://127.0.0.1:5173/`.
- Full automated run: `sh apps/web/e2e/run.sh` (needs Playwright Chromium).

## Not done / next

- Mirror dock, DropZone and bento in Figma.
- Use `DropZone` in `RequestUpload.tsx` and Drive; asymmetric bento for Send, Sent, Audit, Admin.
- Keycloak login page theme in the same look (real email + password form).
- Not verified: real-device dock feel, Safari/Firefox, 761 to 1024px widths, keyboard-focus tooltips, e2e after the latest UI changes, CSP and Trusted Types check in a production build.
- Landing: some mid sections were not reviewed after the recolour.
