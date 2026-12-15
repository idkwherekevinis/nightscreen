# showroom-tex-4 — Showroom · Screenprint

Showroom (ikea-5) unchanged in layout, copy, palette and type. Only the poster/cover tiles and the brand logo mark get a screenprint texture. Text and UI chrome stay clean.

## Texture
One inline SVG filter per mode (`#sp-l`, `#sp-d`), picked with `--tex` on `data-theme` and applied via `filter: var(--tex)` to `.poster` and `.lock svg`.
- Rough edges: `feTurbulence` (0.09) into `feDisplacementMap`, scale 5 light / 4 dark.
- Ink voids: fine `feTurbulence` (0.6, 3 octaves) thresholded by `feComponentTransfer` alpha, cut out of the ink with `feComposite out`. Paper (or dark base) shows through. Rarer in light, where the paper is brighter than the dark base.
- Squeegee streaks: stretched noise (`0.004 0.3`) as a faint ink-dark overlay in light, a faint light overlay in dark, `atop` the ink only.
- Static, no animation. The focus ring and shadow sit on a `.pw` wrapper so they stay crisp.

## Palette and toggle
Same tokens as ikea-5, both modes. Toggle: head script, `ns-theme`, `data-theme` on root. The button moved into the bottom of the left sidebar and the top bar is no longer sticky, so nothing overlaps the 1920×1080 panel.

## Checks (headless Chromium)
- Lowest contrast: light 4.73:1 (large wordmark "screen", needs 3), dark 5.21:1. No AA failures. No text sits on textured areas.
- 0 console errors, 0 external requests, toggle overlaps nothing in the 1920×1080 render.
- Toggle flips, persists across reload, and emulated dark scheme loads dark on first visit.

## Caveats
- Chromium and Safari render the filter. It is raster-cost on 14 tiles, fine for a static page, untested on a low-end TV GPU.
- Inherited from ikea-5: the "screen" half of the wordmark touches the sidebar edge.
