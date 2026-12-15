# Broadcast CRT

## Concept
Nightscreen as a late-night TV station. Phosphor green on tube black, amber channel numbers, a teletext page for "up next", SMPTE color bars where a poster would go, scanlines and a vignette over everything. Channels are literally channels: `CH 02 COMFY`.

## Why it fits
The product already is a TV that runs on its own. Channels, a guide, and "up next" map one-to-one onto broadcast ideas, so the metaphor explains the app without any copy. Monospace type matches the current UI's feel, so it is the smallest jump from today.

## Tradeoffs
- Strongest personality, narrowest audience. It reads as retro-tech, not as cozy anime.
- Scanlines and glow cost readability for small text. Keep body sizes large on a 1080p TV.
- Green-on-black is accessible in contrast but tiring for long sessions; the dim phosphor (`#2FBF73`) carries the secondary text.
- Teletext layout is a fixed grid, so very long titles need truncation rules.

## What to steal
- Channel number as a first-class label (`CH 02`) on the panel, tray, and phone remote.
- The teletext-style "up next" list with times, even in a calmer theme.
- Color bars as the loading / "waiting for stream" state.
- A single glow rule instead of drop shadows.
