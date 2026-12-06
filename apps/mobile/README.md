# Seyf mobile app design

A static prototype of the mobile app. It is **not** part of the npm workspaces, CI or deploy, so it does not touch the website.

It is the website itself at phone width: `styles/app.css` and `styles/skin.css` are copied unchanged from `apps/web/src/styles/`, and every page is the website's own markup (navbar with theme switch and profile, glass dock, stat cards, quick access, lanyard file rack, drive table, send form, install cards) with mock data.

The only change is that the **Inbox is split in half**:

- `inbox.html`: search, the stat cards and quick access, plus a button to the second half.
- `recent.html`: usage donut, next to expire and the recent-files rack.

Other pages: `files.html` (My files), `sent.html`, `send.html`, `requests.html`, `contacts.html`, `guardian-requests.html`, `audit.html`, `open.html` (open a file), `install.html`, `login.html`. The navbar, the dock and its "More" sheet link all of them.

Open `index.html` (phone frame on desktop, full screen on a phone), or serve it:

```bash
python3 -m http.server -d apps/mobile 8099
```

Behaviour is limited to the theme switch, the "More" dock sheet and tabs (`app.js`). Mock data only; no network, keys or crypto.
