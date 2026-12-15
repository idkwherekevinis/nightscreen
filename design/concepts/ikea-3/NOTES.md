# Blueprint Ruled (ikea-3)

Technical-drawing take on paper-zine. Grid-paper background (24px minor, 120px major lines), 1px ruled panels with corner ticks, dimension-style labels (`├─ RUNTIME 24:00 ─┤`, `THE SHELF · 12 TITLES`), square corners, blueprint blue used for rules, fills and headline accents. System fonts only: Helvetica Neue/Arial for headlines and body, system monospace for labels and times.

## Palette
| Token | Light | Dark |
| --- | --- | --- |
| Base | `#F3EAD6` | `#0D1B3D` |
| Panel / paper 2 | `#E9DCBF` | `#13275A` |
| Card | `#FFFAF0` | `#172F68` |
| Ink (text) | `#1D1A16` | `#F1F4FF` |
| Muted text | `#574E41` | `#B3C2EC` |
| Blueprint (fills, rules) | `#2F5FD0` | `#2F5FD0` (rules `#5F8CF0`) |
| Blue text | `#2F5FD0` | `#8FB1FF` |
| Moss (fills) | `#3F9E6A` | `#3F9E6A` |
| Moss text | `#23704A` | `#6FD39A` |
| Marker pink | `#FF9BB8` | `#FF9BB8` |
| Highlighter | `#FFCF3F` | `#FFCF3F` |
| Hard shadow (`--sh`) | `#2F5FD0` | `#4F82FF` |

Stamp red is not used.

## Layout
- 01 Panel: 1920x1080 stage at 75%. Masthead with channel chips, now-playing card (cover, label, progress bar with tick scale and runtime dimension line), up-next as a vertical timeline (9:30, 10:15, 11:00, 12:40) with a connector line and square nodes, then the shelf.
- Shelf: 12 tall book spines with vertical titles on a blue rail. The selected spine is taller, lifted 12px, with a thick border and a hard shadow.
- The sleep-timer line sits on its own row under the times and is `nowrap`.
- 02 Brand: square-screen logo in SVG (fills via tokens), both palettes with hex, type specimen.
- 03 Landing: three non-overlapping cover cards with full titles, four ruled feature cards.

## Toggle
Inline script in `<head>` reads `localStorage['ns-theme']`, falls back to `prefers-color-scheme`, and sets `data-theme` on `<html>` before first paint. The fixed top-right button flips it and stores the choice. All colors are custom properties on `:root` and `[data-theme=dark]`.

## Contrast
Checked by a Playwright script (headless Chromium) over all 147 text nodes in each mode: text color against the rendered background pixels with text hidden, thresholds 4.5:1 normal and 3:1 large.
- Light: all pass. Lowest is 4.21:1 (the large "screen" wordmark in blueprint blue on paper; large text needs 3:1). Lowest normal-size text is above 4.5:1.
- Dark: all pass. Lowest is 5.21:1.
- 0 console errors, 0 external requests. The toggle flips, persists across reload, and honours emulated `prefers-color-scheme` on first load in both modes.
