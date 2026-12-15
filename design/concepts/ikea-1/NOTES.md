# Catalogue / Typewriter (ikea-1)

A ruled catalogue page. Typewriter type leads, moss green leads the color, corners are square, rules are hairline plus one heavy rule. No tape, tilt, stamps or handwriting. System fonts only.

## Type
American Typewriter, then Courier New, then Courier, for every heading, label, table and line of copy. Georgia Black is kept only for the wordmark, the now-playing title, shelf titles, the hero headline and feature heads.

## Accent order
1. Moss: nav chips, "now playing" label, progress bar, primary button, up-next numbers, landing CTA, shelf focus frame, section tags.
2. Blueprint: cover art and small "No." tags on landing features.
3. Pink: cover art only.
4. Highlighter: one focus mark on the playing episode title (underline in dark), plus the "Now playing" tag on the landing page.

## Palette
| Token | Light | Dark |
| --- | --- | --- |
| bg | `#F3EAD6` | `#101A33` (ink-navy) |
| bg2 (page, footer) | `#E9DCBF` | `#0B1226` |
| card | `#FFFAF0` | `#1D2D56` |
| ink / text | `#1D1A16` | `#F3EAD6` |
| muted text | `#5A5042` | `#B9C3DF` |
| hairline | `#B9A987` | `#4A5F99` |
| moss | `#3F9E6A` | `#3F9E6A` |
| moss text | `#1F6B43` | `#5CC58B` |
| blueprint | `#2F5FD0` | `#2F5FD0` |
| pink | `#FF9BB8` | `#FF9BB8` |
| highlighter | `#FFCF3F` | `#FFCF3F` |
| hard shadow | `#1D1A16` | `#3F9E6A` (moss, visible on navy) |

## Layout (1920x1080 stage)
- Masthead: wordmark, joined square chips, issue line, one 8px rule over a hairline.
- Left two thirds: now-playing card with a small cover (catalogue number under it) and a ruled data table (Season, Runtime, Time left, Sleep timer), then progress, one nowrap timing row and one nowrap button row.
- Right third: Up next as a numbered ruled list (01 to 05), with a one-line note below.
- Bottom: the shelf as a bordered 5x2 grid. Each cell has a thumbnail and "No. 001" to "No. 010". The playing title has a moss inner frame.
- Landing: ruled nav, hero with a bordered three-cover table, features as a four-column ruled table.

## Toggle
Button in the sticky top bar. An inline `<head>` script sets `data-theme` on `<html>` before paint from `localStorage["ns-theme"]`, else `prefers-color-scheme`. All colors are CSS custom properties switched by `[data-theme]`.

## Checks (headless Chromium, every text node against its real background)
- 159 text nodes per mode, 0 AA failures, 0 console errors, 0 external requests.
- Lowest ratio for normal-size text: 5.18:1 in both modes.
- Lowest overall: light 4.77:1 (moss text on paper in the 40px wordmark, large text needs 3:1). Dark 5.18:1.
- Toggle flips, persists across reload, and the first load follows emulated prefers-color-scheme.
