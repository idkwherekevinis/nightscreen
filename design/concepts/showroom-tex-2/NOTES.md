# showroom-tex-2 — Showroom "Riso"

Showroom (ikea-5) with a risograph texture on the color blocks and covers. Layout, copy, type and palette are unchanged. Paper surfaces (backgrounds, sidebar, cards, chips) stay clean.

## What the texture does
- **Halftone:** each cover gets a `<u>` overlay with a 6px radial-gradient dot grid, `mix-blend-mode:multiply`, masked so dots show only along the bottom and side edges.
- **Ink density:** an inline SVG filter (`#ink`: feTurbulence, then feColorMatrix to ink-coloured alpha) on the overlay's `::after`. It varies the ink slightly. Opacity 0.35 in light mode, 0.5 in dark.
- **Misregistration:** the cover shapes (`::before` / `::after`) get `drop-shadow(2px 1.5px 0)` as an offset ghost layer. Yellow blocks (selected channel, primary button, CTA, headline highlight, number dots) get a 1.5px/1px offset shadow and a faint edge halftone drawn under the text. No text is offset or filtered.
- Static, no animation, no images.

## Palette
Same as Showroom, light and dark. Texture tones: light uses ink at 16–30% alpha; dark uses deep ink-violet `#080812` at 22–42% alpha, so the dots darken the colors instead of washing them out.

## Toggle
Same mechanism as Showroom (`ns-theme`, `data-theme` on `<html>`, no-flash head script, `prefers-color-scheme` default). The button now sits at the bottom of the left sidebar inside the panel. The old sticky top bar is gone, so nothing overlaps in the 1920×1080 render (checked: no element boxes intersect the button).

## Checks (headless Chrome, text colour vs. pixels sampled under each text node with text hidden)
- Lowest ratio: light 4.73:1 (large "screen" in the wordmark), dark 5.21:1 ("Moss" swatch label). 0 AA failures. Texture never sits under text.
- 0 console errors, 0 external requests.
- Toggle flips and persists across reload. Emulated dark and light schemes both load correctly on first visit.

## Caveats
- Misregistration is a darker offset shadow, not a true second-ink overprint, and it shows on one side of each shape.
- The sidebar wordmark is set to 31px (Showroom's 34px ran past the sidebar edge).
- Text-sampling uses the middle band of each text box, because the landing highlight's yellow overlaps the line above it by a pixel or two.
