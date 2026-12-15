# ikea-2 — Soft Flatpack

Rounded (10–20px) cards and buttons, airy spacing, larger system-sans type. Same three sections as paper-zine: 01 TV panel (1920×1080 stage at 75%), 02 brand sheet, 03 landing page.

## Palette
| Token | Light | Dark |
| --- | --- | --- |
| Page (outside panels) | `#E9DCBF` | `#0A1612` |
| Base (`--bg`) | `#F3EAD6` | `#0F1F1A` (green-black) |
| Card | `#FFFAF0` | `#1B352B` |
| Line / borders | `#1D1A16` | `#4F7A67` |
| Offset shadow | `#1D1A16` | `#2F5A49` |
| Text | `#1D1A16` | `#F3EAD6` |
| Muted text | `#5B5346` | `#B6C8BC` |
| Moss (fills) | `#3F9E6A` | `#3F9E6A` |
| Moss text | `#26704A` | `#5CC58B` |
| Blueprint (fills) | `#2F5FD0` | `#2F5FD0` |
| Blue text | `#2650C0` | `#8FB0FF` |
| Focus ring | `#2F5FD0` | `#8FB0FF` |
| Marker pink | `#FF9BB8` | `#FF9BB8` |
| Highlighter | `#FFCF3F` | `#FFCF3F` |

Stamp red is not used. Fills keep the exact brand colors in both modes. Only text steps lighter or darker.

## Layout
- Panel: masthead (wordmark, channel chips, remote address), large now-playing card, stacked up-next cards (cover chip, title, season or film label), and a shelf.
- Shelf: one horizontal rail of 10 cover cards on a rail line, with a blue focus ring on the selected card.
- Timing: "12:08 in" and "11:52 left" share a row. The sleep timer is its own nowrap line, so nothing wraps.
- Landing: cover cards sit in a plain 3-up grid, so no title is clipped.
- Offset shadows use a `--shadow` token. It is ink in light and a lighter green (`#2F5A49`) in dark, so it still shows on the dark base.

## Toggle
A pill button, fixed top right. A script in `<head>` reads `localStorage["ns-theme"]`, falls back to `prefers-color-scheme`, and sets `data-theme` on `<html>` before first paint. The click handler flips `data-theme` and saves the choice. All colors are custom properties swapped by `[data-theme]`.

## Contrast
Checked in headless Chromium over all 121 text nodes in each mode, against the real background color. Light and dark both pass AA.
- Lowest, light: 4.42:1 (the large Nightscreen wordmark, moss text; large-text threshold is 3). Normal-size text is 4.5 or higher.
- Lowest, dark: 4.87:1 (white text on the `#4F7A67` Line swatch).
- Also checked: 0 console errors, 0 external requests, toggle flips and persists across reload, first load follows emulated `prefers-color-scheme`.
