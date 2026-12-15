# showroom-motion-3 — Shelf focus

Showroom (ikea-5) with a remote-style focus on the shelf. Layout, copy and palette are unchanged except as noted.

## What moves
- One poster row (12 titles) in a clipped viewport. Left/Right arrow keys move focus; Enter selects.
- A highlighter focus ring (4px outline, soft offset shadow) slides from poster to poster (520ms, `cubic-bezier(.2,.7,.2,1)`).
- The focused poster scales to 1.06 and rises 12px. Other posters dim to 62% opacity.
- The row translates so the focused poster stays horizontally centered (560ms).
- Title and a one-line meta/synopsis sit centered under the focus and cross-fade (about 200ms out, then in).
- Enter gently pulses the hero (poster scales to 1.035, title dips to 82% opacity, 900ms).
- `prefers-reduced-motion: reduce` turns off all transitions and animations. Focus still moves, instantly.

## Demo
`index.html?demo=1` loops every 9s with no input: focus starts on item 4, moves right at 1s, 2s and 3s, left at 4.5s, Enter at 7s. Works on the 1920x1080 stage with `transform:none`. Arrow keys also work while it runs.

## Changes from ikea-5
- The sticky top bar is gone. The theme toggle sits at the bottom of the sidebar, inside the stage, so nothing overlaps it.
- The two-group shelf (Continue + All titles) is now one scrolling row labelled "The shelf · All titles". Progress mini-bars were dropped.
- Up-next strip sits slightly higher, wordmark in the sidebar is 29px so it fits.

## Palette and toggle
Same tokens as ikea-5 (light: #f3ead6 / #e9dcbf / #fffaf0 / #1d1a16; dark: #15161f / #1c1d2b / #252842 / #f2eee6; moss, blueprint, pink, highlighter in both).
Inline head script reads `localStorage["ns-theme"]`, falls back to `prefers-color-scheme`, sets `data-theme` before paint.

## Checks (headless Chromium, text colour vs most common pixel under each text node, text hidden for sampling)
- Lowest contrast: light 4.73:1 (large wordmark "screen"), dark 5.21:1. No AA failures (130 text nodes).
- 0 console errors, 0 external requests.
- Toggle flips, persists across reload, emulated dark scheme loads dark on first visit.
- Demo verified by sampling focus state at 0.5, 1.9, 2.9, 3.9, 5.4, 7.3 and 9.5s.

## Caveats
- Contrast was measured with the initial focus. The fade/pulse states are transient and not measured.
- Dimmed posters are artwork, not text, so the dim does not affect AA.
- Row is not clamped at the ends, so focusing the first or last poster leaves empty space on one side.
