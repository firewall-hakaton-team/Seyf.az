# Seyf logo

The mark has to work at 16 px (favicon, tray icon, the S: drive icon in Explorer) and in one colour.
All three options are drawn on a 16-unit grid as a single filled path, so they stay sharp at 16 px and take any colour.

![The three options at 16, 24, 32, 64 and 128 px, on light and dark](logo/options.png)

| Option | File | Idea | At 16 px |
| --- | --- | --- | --- |
| A. Dial | [option-a-dial.svg](logo/option-a-dial.svg) | A safe's dial with its index mark | Reads as a power button. Rejected. |
| B. Keyhole | [option-b-keyhole.svg](logo/option-b-keyhole.svg) | A keyhole cut into a square | Clear, but every lock and password app uses it. Says "lock", not "Seyf". Rejected. |
| **C. Split S** | [option-c-split.svg](logo/option-c-split.svg) | The front of a safe, cut by two bolt slots that read as an S | Clear S, solid shape, no thin lines. **Chosen.** |

## Why C

- *Seyf* means safe. The mark is the safe's door, and the two slots are its bolts. Seen as a whole, it is the letter S.
- It is one solid shape with 1.5-unit slots, so nothing disappears at 16 px or in a 1-bit tray icon.
- It is built from rectangles and quarter circles, and has no gradient, no outline and no second colour. The single path also works as an icon font glyph or a Windows `.ico`.
- It is symmetric under a half turn: the same weight top and bottom, so it sits calmly next to text.

## Files

- [logo/seyf-mark.svg](logo/seyf-mark.svg): the mark, `currentColor`. In the app: `BrandMark` and `Logo` in `apps/web/src/components/Icons.tsx` (the path is `MARK_PATH`).
- [logo/seyf-logo.svg](logo/seyf-logo.svg): mark and wordmark. The wordmark is "Seyf" set in IBM Plex Sans SemiBold, 15/16 of the mark's height, 6 units after it. In the app the wordmark is live text, not outlines.
- [logo/seyf-app-icon.svg](logo/seyf-app-icon.svg): white mark on Seyf blue, square, for app and home-screen icons. The PNGs in `apps/web/public/icons/` are rendered from it.
- `apps/web/public/favicon.svg`: the mark in Seyf blue, lighter blue in dark mode.

## Colour

- Light: `accent` `#2F49C7` on light surfaces. Dark: `#93A5FF`. One colour only: black, white or the accent.
- Minimum size: 16 px. Clear space around it: at least 4 px at 16 px, a quarter of the mark's width above that.

The Windows app (Avalonia) can use the same path and the colours from `design/tokens.json`. Its `seyf.ico` is not changed in this branch.
