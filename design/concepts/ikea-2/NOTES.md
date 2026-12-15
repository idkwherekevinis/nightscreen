# ikea-2 — Soft Flatpack (serif editorial)

A magazine-feature take on paper-zine. Serif titles, humanist sans UI, marker pink leads, soft diffuse shadows, rounded 14–22px corners. Same three sections: 01 TV panel (1920×1080 at 75%), 02 brand sheet, 03 landing page.

## What makes it distinct
- **Layout:** a tall-ish hero with the cover at 40% width on the left and a very large serif title block on the right (no card around it). Up next is a row of four rounded cards below the hero. The shelf is one horizontal rail at the bottom with a thick pink focus ring and a "Selected: …" title line.
- **Type:** Georgia (fallback Bookman Old Style) for wordmark, titles, episode names and feature headings. Gill Sans / Trebuchet / Segoe UI for chips, buttons, timers and body. System fonts only.
- **Accent:** marker pink leads: primary button, active chip, progress bar, selected ring, big-title underline, CTAs. Blueprint is secondary: wordmark "screen", secondary button, section labels, numerals. Moss is cover art and the sleep-timer and shelf labels.

## Palette
| Token | Light | Dark |
| --- | --- | --- |
| Page (outside panels) | `#E9DCBF` | `#0A1612` |
| Base (`--bg`) | `#F3EAD6` | `#0F1F1A` (green-black) |
| Card | `#FFFAF0` | `#1A3329` |
| Line | `#D6C8A6` | `#3B6150` |
| Text | `#1D1A16` | `#F3EAD6` |
| Muted text | `#5B5346` | `#B6C8BC` |
| Moss (fills) | `#3F9E6A` | `#3F9E6A` |
| Moss text | `#26704A` | `#5CC58B` |
| Blueprint (fills) | `#2F5FD0` | `#2F5FD0` |
| Blue text | `#2650C0` | `#8FB0FF` |
| Marker pink | `#FF9BB8` | `#FF9BB8` |
| Highlighter | `#FFCF3F` | `#FFCF3F` |
| Focus ring | pink + ink inner line | pink + paper inner line |

Fills keep the exact brand colors in both modes. Only text steps lighter or darker. Pink is never used as text.

## Shadows
Soft and layered, no hard offsets. Light uses ink-tinted blur. Dark uses a faint green 1px edge plus a deep black blur, so cards still lift off the green-black base.

## Toggle
Pill button, fixed top right (pink). A `<head>` script reads `localStorage["ns-theme"]`, falls back to `prefers-color-scheme`, and sets `data-theme` on `<html>` before first paint. The click handler flips and saves it. All colors are custom properties.

## Checks (headless Chromium, 134 text nodes per mode)
- Lowest contrast, light: 5.02:1 (sleep timer, moss text on base). Dark: 5.21:1 (moss text on card).
- 0 console errors, 0 external requests, no clipped or wrapped timing or title text.
- Toggle flips, persists across reload, and the first load follows emulated `prefers-color-scheme`.
