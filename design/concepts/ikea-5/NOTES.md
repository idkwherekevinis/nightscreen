# ikea-5 — Showroom

Generous whitespace, one hero per screen. Square cards and posters, rounded buttons and chips, light soft shadows, and a single hard offset shadow on the focused item (the now-playing card on the panel, the Download button on the landing page).

## Palette
| Token | Light | Dark |
| --- | --- | --- |
| bg | `#F3EAD6` | `#15161F` (deep ink, blue-violet) |
| bg2 | `#E9DCBF` | `#1E2030` |
| card | `#FFFAF0` | `#262940` |
| text | `#1D1A16` | `#F2EEE6` |
| muted text | `#5A5145` | `#B9B8CD` |
| rule | `#CDBE98` | `#3B3E5C` |
| moss | `#3F9E6A` | `#3F9E6A` |
| moss text | `#256B46` | `#5CC58B` |
| blueprint | `#2F5FD0` | `#2F5FD0` |
| blue text | `#2A55BD` | `#9BB2FF` |
| pink | `#FF9BB8` | `#FF9BB8` |
| highlighter | `#FFCF3F` | `#FFCF3F` |
| hard shadow | `#1D1A16` | `#5A82F2` |

Brand colors are the original paper-zine values in both modes. The "text" steps are used only for small text on the base. Stamp red is not used.

## Layout
- 01 Panel: header (wordmark, channel chips, remote address), one wide now-playing card with a 2:3 poster, a numbered up-next chip strip, then a shelf row of six 2:3 covers with titles beneath and a small Continue row (three mini covers with progress) at the right.
- The timing line is split: "12:08 in" and "11:52 left" sit on one row. The sleep timer is its own no-wrap line below.
- 02 Brand: logo, both palettes, type (Georgia headlines, system sans body).
- 03 Landing: nav, hero with three non-overlapping covers (full titles), four feature cards, footer.

## Toggle
A tiny inline script in `<head>` reads `localStorage["ns-theme"]`, falls back to `prefers-color-scheme`, and sets `data-theme` on `<html>` before first paint. The sticky top-bar button flips the attribute and stores the choice. All colors are CSS custom properties swapped per `data-theme`.

## Checks (headless Chromium, every text node against its real background)
- Light: lowest ratio 4.73:1 (moss-text "screen" wordmark on paper). Dark: lowest 5.21:1. No AA failures (large text held to 3:1).
- 0 console errors, 0 external requests.
- Toggle flips, choice survives reload, and emulated `prefers-color-scheme` is respected on first load in both modes.
- No wrapped or clipped titles or timing line.
