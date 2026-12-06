# Seyf web UI redesign: product research

Status: research input for the redesign. Researched December 2026.

## Scope and method

- Goal: learn how comparable products lay out navigation, the main action, security status, desktop app promotion, send/share flows and expiry.
- Sources: official help centres and docs first. Third-party pages only where noted.
- Anything not found in a source is marked "not confirmed". Layouts change often; check the live product before copying a detail.
- Linear and Vercel were reviewed for general polish only.

## Proton Drive

- **Navigation layout:** Left sidebar. Help docs name My files, Shared, Shared with me, Computers (synced desktops), Photos and Trash. Exact order not confirmed.
- **Primary action:** A "New" button (create document/spreadsheet, upload). Its exact position is not confirmed. Drag and drop into the current folder also uploads.
- **Security status:** The web guide describes end-to-end encryption in text but no on-screen indicator. Encryption is treated as the default, not as a badge. Per-file indicator: not confirmed.
- **Desktop app:** Installers come from the Proton Drive download page. No "download desktop app" link inside the web app is documented (not confirmed). Synced PCs appear under Computers in the sidebar.
- **Send/share flow:** Select item, then Share. Choose a secure link (optional password and expiry) or invite people by email with view/edit role. Manage link later; "Stop sharing" disables it.
- **Expiry:** "Set expiration date" toggle plus date picker in Manage link. No presets documented. A mobile help article caps it at 90 days ahead; web limit not confirmed.

## Tresorit

- **Navigation layout:** Web Access has a navigation bar plus a right-hand details panel (Tresorit 2.0 blog). Tabs for Shared Links and File Requests exist. Current exact sidebar items not confirmed.
- **Primary action:** Not confirmed from docs.
- **Security status:** Not confirmed from docs. Encryption is the product's premise; no documented per-file badge.
- **Desktop app:** Public download page (tresorit.com/download) for Windows, macOS, Linux, no login needed. Sync is desktop-only. In-app placement not confirmed.
- **Send/share flow:** Create link on a file or folder. Link appears under Shared Links, where it can be copied or its settings adjusted. One help page says links cannot be edited after creation; the docs conflict.
- **Expiry:** Shared links default to 30 days. Settings include expiration date, open limit and "disable downloads". Admins can cap expiry and open limit via link policy. Expired or limit-reached links cannot be reactivated. Tresorit Send (separate product): links last 7 days, then files are deleted. A 10-download cap on Send is not confirmed by an official page.
- **File requests:** Right-click folder, create request, add title, optional expiration date and email verification. One request per destination folder.

## Dropbox

- **Navigation layout:** Left sidebar with All files, Photos, Shared, File requests, Deleted files. Less-used items sit under "More" / a grid icon. Whether "Home" still exists: sources disagree.
- **Primary action:** On the Transfer page, "Create transfer" sits on the right. Global primary button placement not confirmed.
- **Security status:** Not shown as a status (no E2EE claim in the researched flows).
- **Desktop app:** Placement of an "install desktop app" link in the web UI not confirmed.
- **Send/share flow (Transfer):** Sidebar grid icon, Transfer, Create transfer. Add files (drag, Upload files, or from Dropbox). Name it (pencil). Settings (gear): expiry, password, download notifications. Create transfer. Then "Send email" or "Copy link".
- **Expiry:** Default 7 or 30 days depending on plan. Standard and higher can extend to up to 1 year with a custom date. Dropdown presets not listed in docs. Download notifications are off by default.

## Google Drive

- **Navigation layout:** Left sidebar. "New" button at the top left. Since Nov 2023 the default landing page is Home instead of My Drive (switchable in Settings). Shared with me, Recent, Starred also present; exact current order not confirmed.
- **Primary action:** "New" at top left of the sidebar (create folder, upload file/folder, new document). Confirmed in Google help.
- **Security status:** Not researched in depth. No encryption indicator in the standard UI is documented here (not confirmed).
- **Desktop app:** Location of "Get Drive for desktop" in the web UI not confirmed.
- **Send/share flow:** Share dialog: add people with a role, or change general access for a link. Expiry is set per person in the same dialog.
- **Expiry:** Expiration is per person's access, set in the share dialog (web and Android only). Since Nov 2025 also for shared-drive files and folders (folders: Viewer only). In My Drive, expired editor access falls back to the parent folder's access. Presets and maximum not confirmed.

## Box

- **Navigation layout:** Collapsible left sidebar. "All Files" renamed to "Files" (hover shows a preview). Recents moved into the Files popover. Synced, Trash, Canvas, Integrations moved under "More".
- **Primary action:** Older guides place a "New" button top right. Placement in the current redesign not confirmed.
- **Security status:** Not shown as a status in the researched pages (not confirmed).
- **Desktop app:** Box Drive gives desktop access. In-app download placement not confirmed.
- **Send/share flow:** Open Share window, copy shared link, or open Link Settings for access level, expiry and more.
- **Expiry:** Link Settings, enable "Disable Shared Link on", pick a calendar date. Admins can enable, default or cap this. A 10-year (3650-day) user limit is reported but not confirmed in Box's own docs. On expiry, content is unshared, not deleted.

## WeTransfer

- **Navigation layout:** Upload panel is the main surface. A Transfers tab lists Sent items. Full sidebar contents not confirmed.
- **Primary action:** One "Transfer" button at the bottom of the transfer panel. The panel is the whole first screen.
- **Security status:** Not shown as a status in the researched pages.
- **Desktop app:** A Mac app exists (help article). Placement in the web UI not confirmed.
- **Send/share flow:** Add files. Choose email or link transfer. Email: enter recipient addresses (sent individually, sender gets a download confirmation). Link: get a URL, no recipient field. Click Transfer.
- **Expiry:** Free and Starter: capped at 3 days, cannot remove. Ultimate and above: any date, custom duration, or no expiry. Set via the ellipsis or "Expires in" dropdown in the panel. Ultimate saves the last choice as default. Can be changed later under Transfers > Sent; recipient emails still show the old date. Exact presets not listed.

## Wire

- **Navigation layout:** Conversation list on the left. Exact sidebar items (Archive, Settings) not confirmed.
- **Primary action:** Not confirmed. File sending uses a file button inside a conversation.
- **Security status:** Per-device key fingerprints. A conversation is marked "verified" once all devices on both sides are verified; users are alerted if a contact adds a device. ID Shield (on-prem and private cloud only) automates this with certificates, removing manual fingerprint comparison. Exact icon not confirmed.
- **Desktop app:** Desktop clients for macOS and Windows exist. Promotion in the web app not confirmed.
- **Send/share flow:** Inside a conversation, click the file button and pick files. Team admins can disable file sharing. Limits: 25 MB personal, 100 MB teams.
- **Expiry:** Self-deleting message timers exist (user or group admin; team admins can force a timeout). Exact timer values not confirmed.

## Bitwarden (incl. Bitwarden Send)

- **Navigation layout:** Web vault navigation includes Send as its own item. Other items (Vaults, Tools, Reports, Settings) not confirmed in detail.
- **Primary action:** "+ New Send" button on the Send page. Position on the page not confirmed.
- **Security status:** Not shown as a constant badge. Email verification is a precondition for Sends.
- **Desktop app:** Not confirmed.
- **Send/share flow:** Send in nav, + New Send, choose Text or File, enter name (visible to recipient), open Options for lifespan and privacy, save and copy link.
- **Expiry:** Two separate dates. Deletion date: default 7 days, max 31 days; examples 1 hour, 1 day, 14 days, 31 days (full list not confirmed). Expiration date (web/desktop): examples 1 hour, 1 day, 7 days, or custom date-time; default is never. Maximum access count: default unlimited, counts downloads for files. Sender sees "Expired", "Max access count reached" or "Pending Deletion" status icons.

## 1Password

- **Navigation layout:** Left sidebar with a vault/account selector at the top and Watchtower as a sidebar item. Other items not confirmed.
- **Primary action:** "New Item" placement not confirmed.
- **Security status:** Collected in one place, Watchtower, as a dashboard of issues. Not shown on every item.
- **Desktop app:** Not confirmed.
- **Send/share flow:** Select item, Share. Choose expiry and who can view (anyone with link, specific emails, or a whole domain on Business). Copy Link. Recipients added by email must verify their address. Changes are not synced; share a new link.
- **Expiry:** Fixed presets: 1 hour, 1 day, 7 days, 14 days, 30 days. No custom duration (community request). Business admins can set a default and a maximum from the same presets. Item files over 250 MB cannot be shared.

## Linear (polish only)

- Navigation: left sidebar, personalisable (right-click, drag to reorder), fully collapsible with `[`.
- March 2024 redesign: higher density in Inbox, better contrast in default themes; sidebar labels, icons and buttons aligned "felt more than seen".
- March 2026 refresh: described as calmer and more consistent, easier to scan. Detailed changes not confirmed.
- Takeaway: calm comes from alignment, consistent icon weight and contrast, not decoration.

## Vercel (polish only, Web Interface Guidelines)

- Motion: animate only to clarify cause and effect. Prefer CSS. Animate transform and opacity only. Never `transition: all`. Animations must be interruptible.
- Reduced motion: provide a reduced-motion variant for every animation.
- States: design empty, sparse, dense and error states. Every screen offers a next step. Skeletons that match final layout. Short delay before spinners.
- Typography: tabular numerals for figures. Preload and subset fonts. Space between number and unit.
- Focus: visible `:focus-visible` rings, higher contrast than rest state, never hidden under sticky headers.
- Copy: active voice, specific button labels ("Send transfer", not "Continue").

## Patterns across products

- Every file product uses a left sidebar with a short list of places. Less-used items move under "More" (Dropbox, Box).
- One main action per screen. Drive uses a top-left "New". Transfer tools (WeTransfer, Dropbox Transfer) make the send panel itself the main surface.
- E2EE products (Proton, Tresorit, Bitwarden) do not badge every file. Detailed security lives in one place (1Password Watchtower, Wire device verification).
- Desktop app downloads mostly live on public download pages. No product in this set was confirmed to use a dashboard tile.
- Expiry: either fixed presets (1Password) or presets plus custom date (Bitwarden). Plans and admins cap the maximum (WeTransfer, Dropbox, Tresorit, 1Password, Box).
- Senders see clear status words on sent items: "Expired", "Max access count reached" (Bitwarden), active/expired lists (Dropbox).

## Decisions for Seyf

1. Sidebar holds only: My files, Send, Inbox, File requests, Contacts. Audit log and Settings go at the bottom, Settings via the account menu.
   Reason: Dropbox and Box keep a short sidebar and move rare items under "More"; Linear shows calm comes from a short, aligned list.
2. One primary button, "Send files", at the top of the sidebar. On My files it becomes "Upload". No other filled buttons on the same screen.
   Reason: Drive's single top-left "New" and WeTransfer's single "Transfer" button make the next step obvious.
3. Show at most one quiet status line (e.g. "End-to-end encrypted" with a small lock in the sidebar footer). Move fingerprints, devices and audit detail to Settings → Security.
   Reason: Proton, Tresorit and Bitwarden do not badge every file; 1Password collects security in Watchtower; Wire keeps fingerprints in device verification.
4. Contacts show a single "Verified" or "Not verified" word. Full fingerprint appears only on the contact detail page.
   Reason: Wire marks a conversation "verified" and keeps fingerprint comparison one level down.
5. "Get the Windows app" lives in the account menu and in Settings → Devices, plus one dismissible hint on first visit to My files. No dashboard tile.
   Reason: Proton and Tresorit use download pages and a Computers/devices view, not a dashboard tile.
6. Send flow is one panel: files, recipients, message, expiry, download limit, then "Send transfer". Advanced options collapse under "Options".
   Reason: Dropbox Transfer and WeTransfer use one panel with settings behind a gear or ellipsis; Bitwarden hides lifespan under Options.
7. After sending, show a summary card: recipients, file count and total size, expiry date, downloads used of limit, and a plain status word (Active, Expired, Limit reached, Revoked).
   Reason: Bitwarden shows "Expired" and "Max access count reached"; Dropbox lists active and expired transfers.
8. Expiry presets: 1 day, 7 days (default), 30 days, Never (only if admin policy allows), Custom date and time. Admin policy can hide options above a maximum.
   Reason: 1Password uses fixed presets with admin caps; Bitwarden adds a custom date-time; WeTransfer and Box allow no expiry only on higher tiers or by policy.
9. Show the resolved date next to the chosen preset ("7 days · expires 13 Dec, 17:00") and allow changing it after sending.
   Reason: WeTransfer lets senders change expiry later and warns that recipient emails show the old date.
10. Every list has a short empty state: one sentence, one action ("No transfers yet. Send files"). No illustrations larger than an icon.
    Reason: Vercel's guidelines ask for designed empty states that always offer a next step.
11. Motion: 120–200 ms, opacity and transform only, interruptible, used only for panels, toasts and upload progress. Disabled under prefers-reduced-motion.
    Reason: Vercel requires interruptible, purposeful motion with a reduced-motion variant.
12. Density and type: compact rows (about 40 px), one sans-serif family, two weights, tabular numerals for sizes, dates and counts, visible focus rings.
    Reason: Linear raised density and contrast for scanning; Vercel asks for tabular numerals and visible :focus-visible rings.

## As built (design/ui-rebuild)

Where the redesign follows the decisions above, and where it differs and why.

- **1, 2. Navigation and the one primary action.** Built. Inbox stays first (it is where shared files land), then My files, Sent, File requests; Contacts, Guardian requests and the role pages follow after a gap (no section label). The sidebar button keeps the existing name "New transfer". It is the only filled button on a screen; on pages with their own main action (New transfer, opening a file, File requests, Audit log) it turns into a plain button. No separate "Upload" variant on My files: Upload there is a normal button.
- **3. Quiet security status.** Built: one "End-to-end encrypted" line in the sidebar footer, linking to Settings → Security. The fingerprint, the audit check and the key history moved there, each with one sentence. The loud banner when the audit history changes stays.
- **4. Contacts.** Partly. The list shows Verified / Not verified, but keeps each fingerprint in the row, because comparing it is how you verify.
- **5. Windows app.** Built: account menu → Get the Windows app, Settings → Devices, and a one-time dismissible hint on My files. The download button appears when the build sets `VITE_WINDOWS_APP_URL`; otherwise the page says the IT team provides the installer.
- **6. Send in one panel.** Not changed: the sections stay as they were (they carry the policy check and trust warnings). Only the expiry control and the summary were rebuilt.
- **7. Summary.** Built for the form: files and recipients listed (first three, then "+ N more"), long names cut with an ellipsis and shown in full on hover, the resolved expiry date, opens, watermark, content check.
- **8, 9. Expiry.** Presets 1 day, 7 days (default), 30 days, filtered by the label's maximum, plus Custom (date and time, at least 5 minutes ahead, no later than the label allows). The resolved date shows under the control and in the summary. **No "Never"**: every label has a maximum lifetime (24 hours to 30 days) and the server rejects anything later. Changing expiry after sending is not built (it needs a new API).
- **10. Empty states.** One sentence and, where useful, one action.
- **11. Motion.** The entrance choreography and count-ups are gone. One authored moment remains: the dial on the sign-in page turns once (right, left, right) and settles. Everything else: hover/focus colour changes (120 ms), the dialog fade (180 ms), the phone drawer slide, spinners. All of it is off under prefers-reduced-motion.
- **12. Density and type.** IBM Plex Sans with Plex Mono for fingerprints and codes; three weights; tabular figures in tables.

## Visual direction, second pass

The first rebuild was calm but generic: an off-white canvas, a stock blue accent and the same white card on every screen. It could have been any SaaS product. The second pass takes its look from the object the product is named after.

**Trend check (late 2026).** We looked at the daily tools and trust products that set the bar: Linear, Raycast, Vercel, Attio, Mercury, 1Password and Proton Drive (screens in [references/](references/)). They share these traits:

- A strong surface colour that carries the brand, so the accent can stay rare. Examples: Linear's near-black, Raycast's black, Mercury's photographic sky, 1Password's navy.
- One saturated accent used for one thing: the main action or the current state.
- Dense, plain tables and lists. No decoration in the working area; the brand lives in the frame, the first screen and one detail.
- One memorable hero object on the first screen: Vercel's triangle, Raycast's red slashes, Linear's product shot. It is shown once, not repeated on every page.

**The object.** *Seyf* is Azerbaijani for safe. An old safe is steel painted in deep green enamel, with a brass combination dial and a brass handle. That gives the palette and the signature:

| Token | Hex | OKLCH | Used for |
| --- | --- | --- | --- |
| enamel | `#0A2B1E` | 0.26 0.045 165 | The sidebar, the phone header, the sign-in door, the Send summary. The same in both themes. |
| brass | `#E5BE77` | 0.82 0.10 82 | Only on enamel: the logo mark, the current page icon, the main action, the dial. |
| accent (light) | `#1B5A43` | 0.42 0.075 165 | Enamel lifted for use on paper: buttons, links, focus. |
| paper | `#F3F7F4` | 0.972 0.005 150 | The page background. Cool, faintly green: not cream, not grey. |
| ink | `#121E18` | 0.22 0.02 165 | Text. Green-black, so it belongs to the enamel. |

Rule: **brass on enamel, enamel on paper.** Labels keep their meaning colours (grey, green, amber, garnet). Every text pair passes WCAG AA, including the enamel and brass pairs; `node design/build-tokens.mjs` checks this.

**The signature: the dial.**
- The sign-in page is split. On the left is the safe door: enamel, with a large combination dial that turns once on load and then settles. On the right is the form, on paper.
- While files encrypt and upload, the send button shows a small dial whose ticks light up with progress.
- The Send summary is an enamel panel. Its one brass button is the safe's handle.

Nothing else moves, and the dial is still under prefers-reduced-motion.

**Kept from main, without the clutter:** one big number, the inbox count ("7 ready to open", with how many expire within a day), in place of main's eight dashboard tiles. Page titles are set in Schibsted Grotesk (self-hosted, so the CSP is unchanged); the interface stays in IBM Plex Sans.

**Removed as AI tells:** middle-dot meta strings ("A · B · C"), the "People and keys" section label, the "Ready to open" pill repeated on every inbox row (now only exceptions get a badge, and files expiring within a day show their countdown in amber), the stock blue.

**Skills consulted** (read as checklists, not run): Anthropic `frontend-design`, `impeccable` (pbakaus), `taste-skill` (Leonxlnx), Emil Kowalski's design-engineering skills, `hallmark` (nutlope).

## Sources

- https://proton.me/support/drive-web-guide
- https://proton.me/support/password-protect-files-proton-drive
- https://proton.me/support/proton-drive-mobile-share-files-folders
- https://proton.me/support/proton-drive-windows-app
- https://support.tresorit.com/hc/en-us/articles/360005537333-Manage-shared-links
- https://support.tresorit.com/hc/en-us/articles/7408783275282-Limitations-of-shared-links
- https://tresorit.com/blog/launching-link-settings-policy
- https://support.tresorit.com/hc/en-us/articles/360012710939-Create-file-requests
- https://support.tresorit.com/hc/en-us/articles/360012183493-Tresorit-Send-FAQ
- https://tresorit.com/blog/tresorit-2-0-ready-for-mac-and-windows-ultra-secure-and-even-easier-to-use
- https://tresorit.com/download
- https://help.dropbox.com/share/create-dropbox-transfer
- https://help.dropbox.com/share/dropbox-transfer
- https://help.dropbox.com/installs/homepage
- https://support.google.com/drive/answer/2424384
- https://workspaceupdates.googleblog.com/2023/11/introducing-new-homepage-view-in-google-drive.html
- https://workspaceupdates.googleblog.com/2022/10/expiring-access-controls-google-drive.html
- https://workspaceupdates.googleblog.com/2025/11/set-sharing-expirations-files-and-folders.html
- https://support.box.com/hc/en-us/articles/43938600160019-A-modernized-web-experience-to-streamline-your-workflow
- https://support.box.com/hc/en-us/articles/360043697554
- https://support.box.com/hc/en-us/articles/360044195893-Shared-Links-Frequently-Asked-Questions
- https://case.edu/news/note-recent-updates-made-default-expiration-settings-public-box-shared-links
- https://wetransfer.com/help-center/how-to/send-a-transfer
- https://wetransfer.com/help-center/how-to/set-or-modify-expiry
- https://wetransfer.com/resources/file-sharing-with-expiration
- https://support.wire.com/hc/en-us/articles/207692235
- https://support.wire.com/hc/articles/207859815
- https://support.wire.com/hc/en-us/articles/9211300150685-ID-Shield
- https://support.wire.com/hc/en-us/articles/208368315-Send-a-file
- https://support.wire.com/hc/en-us/articles/213216845-How-do-Timed-Messages-work-
- https://bitwarden.com/help/send-lifespan/
- https://bitwarden.com/help/create-send/
- https://support.1password.com/share-items/
- https://developer.1password.com/docs/sdks/share-items
- https://support.1password.com/watchtower/
- https://linear.app/now/how-we-redesigned-the-linear-ui
- https://linear.app/changelog/2024-03-20-new-linear-ui
- https://linear.app/changelog/2024-12-18-personalized-sidebar
- https://linear.app/changelog/2026-03-12-ui-refresh
- https://vercel.com/design/guidelines
- https://linear.app/
- https://www.raycast.com/
- https://vercel.com/
- https://attio.com/
- https://mercury.com/
- https://1password.com/
- https://proton.me/drive
- https://github.com/anthropics/skills (frontend-design)
- https://github.com/pbakaus/impeccable
- https://github.com/Leonxlnx/taste-skill
- https://github.com/emilkowalski/skill
- https://github.com/nutlope/hallmark
