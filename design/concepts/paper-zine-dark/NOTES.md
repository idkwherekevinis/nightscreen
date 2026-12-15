# Paper Zine Dark

Round-1 "paper-zine" with the same layout (panel, brand sheet, landing page; same grid, shelf, now-playing card, up-next list, cover tiles), in dark mode and a calmer voice.

## Palette
| Role | Hex |
| --- | --- |
| Black (base) | `#0A0A0B` |
| Panel | `#131315` |
| Card | `#1B1B1E` |
| Line (borders) | `#46464C` |
| Text | `#F3EEEA` |
| Muted text | `#B4AEB0` |
| Pink (main accent) | `#FF9BB8` |
| Green (accent) | `#3F9E6A` |
| Green text | `#5CC58B` |
| Deep green (tile fills) | `#16291F` |

Pink, black and green are the source colors, kept as-is. `#5CC58B` is a lighter green used only for small text on dark.

## Contrast
Checked in headless Chromium against each text element's real background. Lowest ratio is 5.95:1 (black text on `#3F9E6A`). Body text is 8:1 or higher. Everything is WCAG AA, most of it AAA.

## Removed or toned down
- Red, yellow and blue are gone. Cover tiles use pink, green, deep green and neutrals only.
- All rotation removed (cards, panels, chips, swatches, CTA).
- Tape and the tilted rubber stamp removed. NOW PLAYING is a small green outlined label.
- Handwriting fonts removed. Headlines are Georgia, body is typewriter/Courier.
- Sticky notes became a plain left-ruled line. Striped progress bar is a solid green bar.
- Hard offset shadows stay, in pink or green on the key cards and black on the rest.

## Copy changes
- "issue no. 342 · tuesday night" → "Tuesday night"
- "up next, in order of appearance" → "Up next"
- "remember: you don't have to do anything. it just keeps going ✿" → "Playback continues on its own. No input needed."
- "Not this one" → "Skip show"
- "a TV station for one (1) person" → "A TV channel for one person"; "*no clicking required" folded into the paragraph
- "Channels, like mixtapes" → "Channels"; "Home-grown & private" → "Local and private"
- "now playing → ep 5 of ∞" → "Now playing · episode 5"; "Download — it's free" → "Download — free"
- Footer joke and "goodnight ☾" removed.

## Neutral copy pass
Nightscreen is for movies and shows in general, so no copy implies a single genre. Shelf titles are a mix of series and films.
- "Your anime. On its own." → "Your shelf. On its own."
- "Build a shelf of shows." → "Build a shelf of movies and shows."
- "Episode ends, next one starts. ... binge a few in a row ... skip the openings." → "When an episode or film ends, the next one starts. ... play a few in a row ... skip intros."
- "Group shows into ..." → "Group movies and shows into ..."
- "next-show" → "next-title"; "Skip show" → "Skip title"
- "sleep timer: end of episode" → "sleep timer: end of this one"
- Landing scrap "Now playing · episode 5" → "Now playing · Night Bus 9"
- Up next "Paper Comet · S1E1" → "Paper Comet · Film" (shows a film entry)
- Shelf title "Saltwind Academy" → "The Salt Road"

## Tradeoffs
- Less personality. The zine feel now comes from the dot texture, hard shadows and serif/typewriter pairing.
- Black offset shadows are invisible on a near-black base. Only the now-playing card, up next and the CTA use colored shadows.
- Landing collage cards overlap and clip text, as in the original.
- Typewriter and Georgia vary by OS.
