# showroom-tex-3 — Showroom / Kraft

Showroom (ikea-5) layout, copy and type unchanged. Only the neutral surfaces change: warm kraft paper and cardboard texture, static and hand-coded.

## Texture
- Page, panel and landing: fibre noise (two inline SVG `feTurbulence` layers in a data-URI tile, one stretched horizontally for fibres, one fine for speckle, `feColorMatrix` to a low alpha) plus very faint vertical corrugation (`--corr2`).
- Sidebar, landing nav, footer: same fibre noise plus stronger corrugation lines (`--corr`, repeating-linear-gradient, 9px pitch).
- Cards, feature cards, chips, buttons: lighter board stock (fibre noise over `--card`) with a faint pressed edge (`--edge`, inset 1px line, light top lip, darker bottom lip).
- Light mode uses brown fibres on kraft. Dark mode uses warm light fibres and darker corrugation grooves at lower alpha. Posters and the yellow fills carry no texture.
- No animation, no external requests (data URIs only), one tile per mode.

## Palette
Accent hexes are unchanged (moss `#3F9E6A`, blueprint `#2F5FD0`, pink `#FF9BB8`, highlighter `#FFCF3F`, ink `#1D1A16`).

| Token | Light | Dark |
| --- | --- | --- |
| bg | `#EADCB9` kraft | `#241D17` ink-brown |
| sidebar | `#E0CFA6` | `#2D251D` |
| card | `#FBF3E1` board | `#3B3026` |
| text | `#1D1A16` | `#F2EEE6` |
| muted | `#453C30` | `#DACFBD` |
| rule | `#BFA97C` | `#58493B` |
| moss text | `#18512F` | `#6DD099` |
| blue text | `#2148A0` | `#9BB2FF` |

Text tokens for moss, blue and muted were darkened or lightened a step from Showroom so they hold AA on the textured surfaces.

## Toggle
Same mechanism as Showroom (`ns-theme`, `data-theme` on `<html>`, no-flash head script, prefers-color-scheme default). The sticky top bar is gone. The toggle now sits at the bottom of the sidebar inside the panel, with a second one at the bottom of the landing nav. Neither overlaps anything at 1920×1080 (button bottom at y=1036).

## Checks (headless Chromium)
Text colour vs the worst-case pixel under each text box, taken from a screenshot with text hidden, so the texture and gradients are included.
- 138 text nodes per mode, 0 AA failures. Lowest ratio: light 4.46:1 (large wordmark "screen", needs 3:1), dark 4.76:1 (also "screen"). Lowest small text is above 4.5:1 in both modes.
- 0 console errors, 0 external requests.
- Toggle flips, persists across reload, and an emulated dark scheme loads dark on first visit.

## Caveats
- The landing headline "Your shelf." reads 1.27:1 in a naive full-box sample because the yellow highlight of the next line overlaps the bottom of its box. The check clips that box to the top 55%, where the glyphs are. Pixels there pass.
- The brand sheet swatches show the kraft hexes in place of Showroom's paper hexes.
