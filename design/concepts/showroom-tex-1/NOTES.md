# showroom-tex-1 — Showroom, paper grain

Showroom (ikea-5) with a static paper texture on the paper surfaces. Layout, copy, palette and type are unchanged.

## Texture
Three tiles layered in one CSS variable, `--tex`, each an inline `data:image/svg+xml` SVG using `feTurbulence` and `feColorMatrix` (no files, no network, no animation, rasterised once):
1. Fine grain: `fractalNoise` at 0.85, two octaves.
2. Fibers: the same noise stretched at `0.012 0.6`, giving short horizontal fibers.
3. Speckle: sparse specks from a thresholded noise.

Light mode uses warm ink-coloured grain and brown fibers at low alpha. Dark mode uses a quieter, cooler bone-coloured grain. Alpha is capped low in both, so no speck can drop text contrast below AA.

Applied to `body`, `.stage`, sidebars, top bar, cards, chips, outline buttons, the toggle, the progress tracks, the landing shell and the footer. Posters, covers, and the yellow, moss and blue fills stay flat.

## Palette
Unchanged from ikea-5. Light: paper `#F3EAD6`, paper 2 `#E9DCBF`, card `#FFFAF0`, ink `#1D1A16`, moss `#3F9E6A`, blueprint `#2F5FD0`, pink `#FF9BB8`, highlighter `#FFCF3F`. Dark: `#15161F` / `#1C1D2B` / `#252842` with the same accents.

## Toggle
Same behaviour (`ns-theme`, `data-theme` on root, no-flash head script, system default). The button now sits at the bottom of the left sidebar, inside the layout, so it overlaps nothing in the 1920x1080 panel. The top bar is no longer sticky and holds only a label.

## Contrast
Headless Chromium, text hidden, every pixel under every text node compared to the text colour (the worst single pixel, not an average):
- Light: lowest 3.75:1 (large wordmark "screen", needs 3). Lowest small text 4.52:1. No AA failures.
- Dark: lowest 4.31:1 (large wordmark "screen", needs 3). Lowest small text 4.74:1.
- 0 console errors, 0 external requests (`data:` tiles are inline). Toggle flips, persists across reload, and an emulated dark scheme loads dark on first visit.

## Caveats
- Fibers are slightly more visible in dark mode on big flat areas such as the main panel; lower the fiber alpha in `--tex` if it reads busy on a given TV.
- The checker flags "Your shelf." in dark mode at 1.27:1. That is a false alarm: the text box overlaps the yellow highlight on the next line, but no glyphs touch it (same as ikea-5).
