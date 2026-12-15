# Catalogue (ikea-1)

Closest to the original paper-zine layout. Square corners, a hard 4px border plus a hairline inner rule on panels, medium density. No tape, tilt, stamps or handwriting. System fonts only (Georgia headlines, Helvetica/Arial body).

## Palette
| Token | Light | Dark |
| --- | --- | --- |
| bg | `#F3EAD6` | `#101A33` (ink-navy) |
| bg2 (page, footer) | `#E9DCBF` | `#0B1226` |
| card | `#FFFAF0` | `#1D2D56` |
| ink / text | `#1D1A16` | `#F3EAD6` |
| muted text | `#5A5042` | `#B9C3DF` |
| hairline | `#B9A987` | `#3B4F85` |
| moss | `#3F9E6A` | `#3F9E6A` |
| moss text | `#1F6B43` | `#5CC58B` |
| blueprint | `#2F5FD0` | `#2F5FD0` |
| blue text | `#2F5FD0` | `#9DB4FF` |
| pink | `#FF9BB8` | `#FF9BB8` |
| highlighter | `#FFCF3F` | `#FFCF3F` |
| hard shadow | `#1D1A16` | `#2F5FD0` (blueprint, visible on navy) |

Stamp red is not used. Pink and highlighter are fills only in light mode, with ink text on them.

## Layout
- 01 Panel: masthead with channel chips, now-playing card (left), numbered ruled Up next (right), shelf in a framed panel as one row of 10 cover cards.
- 02 Brand: logo, palette for both modes, type.
- 03 Landing: nav, hero, three cover cards in a row (all titles full, two-line height reserved), four feature cards.
- Timing line: elapsed and remaining sit on one nowrap row. The sleep timer is its own line below. Action buttons are nowrap and fit one row.

## Toggle
A button in the sticky top bar. A tiny inline script in `<head>` sets `data-theme` on `<html>` before paint, from `localStorage["ns-theme"]`, else `prefers-color-scheme`. The button flips the attribute and saves the choice. All colors are CSS custom properties switched by `[data-theme]`.

## Checks (headless Chromium, every text node vs. its real background)
- 135 text nodes per mode, 0 AA failures, 0 console errors, 0 external requests.
- Lowest ratio for normal-size text: 5.18:1 in both modes (ink on moss).
- Lowest overall: light 4.21:1 (blueprint on paper, 76px wordmark, large text, needs 3:1). Dark 5.18:1.
- Toggle flips, persists across reload, and the first load follows emulated prefers-color-scheme.
