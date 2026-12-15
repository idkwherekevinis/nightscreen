# ikea-4 — Color Block

Solid moss, blueprint, highlighter and pink fields carry the layout. Big heavy sans headlines, almost no borders, solid offset shadows. Same three sections as paper-zine: 01 TV panel (1920x1080, scaled 75%), 02 brand sheet, 03 landing page.

## Palette
| Token | Light | Dark |
| --- | --- | --- |
| `--bg` page | `#F3EAD6` | `#0E2230` ink-teal |
| `--bg2` | `#E9DCBF` | `#0A1A26` |
| `--card` | `#FFFAF0` | `#17394D` |
| `--ink` text | `#1D1A16` | `#F3EAD6` |
| `--mute` | `#52483A` | `#B6C8D3` |
| `--sh` offset shadow | `#1D1A16` | `#3A7EA3` |
| `--moss` | `#3F9E6A` | `#3F9E6A` |
| `--blue` | `#2F5FD0` | `#2F5FD0` |
| `--pink` | `#FF9BB8` | `#FF9BB8` |
| `--hl` | `#FFCF3F` | `#FFCF3F` |
| `--blk` (text on color blocks) | `#1D1A16` | `#0A1A26` |
| `--acc` (accent text on bg) | `#2F5FD0` | `#FF9BB8` |
| `--accm` (moss text on bg) | `#2B7A50` | `#5CC58B` |

Color blocks are identical in both modes. Only the page, cards, text and shadow swap. Stamp red `#E5412D` is not used.

## Layout
- Panel: wordmark and channel chips on top. Now playing is a large moss block with a blueprint/highlighter/pink cover. Up next is a blueprint block holding four ticket stubs (highlighter number stub, dashed tear line, round notches cut in the edges with radial gradients). A pink block carries the "no input needed" line. The shelf is a 5x2 grid of larger tiles (132px cover square plus title and type).
- Brand: moss logo block, blueprint usage block, a palette card with both modes' swatches, a pink type block.
- Landing: big headline with a highlighter bar, a blueprint collage block with three full cover cards (no overlap, no clipping), four feature blocks (moss, blueprint, highlighter, pink).
- Fixes from the dark version: the time line is `nowrap` in a wide enough column; every title is fully visible; shadows use the `--sh` token, a lighter teal in dark so they stay visible.

## Toggle
A `<button id="tog">` fixed top right. A head script sets `data-theme` on `<html>` before first paint from `localStorage['ns-theme']`, else `prefers-color-scheme`. The button flips `data-theme` and saves the choice. All colors are custom properties under `[data-theme=light]` and `[data-theme=dark]`.

## Checks (headless Chromium, Playwright, all 141 text nodes, both modes)
- Lowest ratio, light: 4.21:1, the 72px blueprint "screen" in the nav/footer wordmark on `#E9DCBF` (large text, needs 3:1). Lowest normal-size text: 5.21:1 (ink on moss).
- Lowest ratio, dark: 5.21:1 (ink on moss).
- 0 failures against AA, 0 console errors, 0 external requests.
- Toggle flips, persists across reload, and the first load follows emulated `prefers-color-scheme` in both modes.
- No title clipping on shelf tiles or landing covers. Timing line stays on one row.
