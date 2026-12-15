# ikea-5 — Showroom / Sidebar

Calm, lots of whitespace, one hero. A left sidebar holds the logo, the channel list and the remote address. Highlighter yellow leads, moss is secondary.

## Type
Rounded geometric sans, system only: `"Avenir Next", Avenir, Futura, "Trebuchet MS", system-ui`. Weights 300 (episode lines), 400 (body), 500 (titles, buttons). Never heavy. Small labels are uppercase with about 0.24em tracking. The big title is 88px at 500.

## Accent
- Highlighter yellow (`#FFCF3F`) leads: primary button, selected channel, progress fill, up-next numbers, focus outline on the playing poster and the selected shelf item, landing CTA and the highlighted phrase in the landing headline. Ink text sits on every yellow fill.
- Moss is secondary: now-playing tag, "Continue" sub-label, wordmark tail.
- Blueprint is small: section numbers, sleep-timer line.

## Palette
| Token | Light | Dark |
| --- | --- | --- |
| bg | `#F3EAD6` | `#15161F` (deep ink, blue-violet) |
| bg2 / sidebar | `#E9DCBF` | `#1C1D2B` |
| card | `#FFFAF0` | `#252842` |
| text | `#1D1A16` | `#F2EEE6` |
| muted text | `#5A5145` | `#B9B8CD` |
| rule | `#CDBE98` | `#3B3E5C` |
| highlighter | `#FFCF3F` | `#FFCF3F` |
| moss | `#3F9E6A` | `#3F9E6A` |
| moss text | `#256B46` | `#5CC58B` |
| blueprint | `#2F5FD0` | `#2F5FD0` |
| blue text | `#2A55BD` | `#9BB2FF` |
| pink | `#FF9BB8` | `#FF9BB8` |

## Layout
- 01 Panel (1920×1080): 260px sidebar (logo, Channels list with Everything selected, remote address at the bottom). Main area: centered hero (2:3 cover beside title block, timing line, sleep timer, buttons), a centered strip of numbered up-next chips, then a bottom shelf row of seven large 2:3 posters. The first three sit under a "Continue" sub-label with progress bars.
- Corners: square cards and posters, rounded chips, buttons and sidebar items. Shadows are soft, with a hairline border so they read in dark mode.
- 02 Brand: logo, both palettes, type specimen.
- 03 Landing: left vertical nav (same sidebar idea), centered hero with a yellow highlight behind "On its own.", four covers, 2×2 feature cards.

## Toggle
Inline `<head>` script reads `localStorage["ns-theme"]`, falls back to `prefers-color-scheme`, sets `data-theme` on `<html>` before paint. The sticky top button flips and stores it.

## Checks (headless Chromium, text colour vs the most common pixel under each text node)
- Lowest ratio: light 4.73:1 (large wordmark "screen"), dark 5.21:1. No AA failures.
- 0 console errors, 0 external requests.
- Toggle flips, persists across reload, and emulated dark scheme loads dark on first visit.
