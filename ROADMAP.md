# Nightscreen roadmap

Nightscreen should feel like a TV channel made of the anime you like: it starts
in a second, runs all day without fuss, and never needs a terminal.

This plan comes from a full audit (correctness, security, speed, usability,
packaging, tests and publish readiness) and a look at what people ask for in
Jellyfin, Tunarr/ErsatzTV, ani-cli and the Stremio addon world. Items marked
**done** landed in the same pull request as this file.

## Decisions

- **Stay on Electron.** The server already runs on Electron's own Node, so no
  second runtime ships. Tauri 2 would make the deb, dmg and Windows installer
  about 3× smaller and save 100–250 MB of RAM, but it needs a separate Node
  sidecar per platform, tests across three web engines (WebKitGTK varies by
  distro), and a rewrite of packaging that already builds on all three systems.
  Revisit if download size becomes a hard requirement or auto-update on macOS
  without an Apple certificate matters.
- **Stream sources are the user's.** Nightscreen hosts nothing and recommends
  nothing. Before a public release the built-in Torrentio entries should go,
  replaced by a first-run "add a Stremio addon you're allowed to use" step.
  That is the owner's call, so it is listed under *Before publishing*.
- **Home network only.** The PIN is good enough for a home Wi-Fi, not the
  internet. For remote use, point people at a VPN such as Tailscale.

## Now: fixes from the audit

Correctness
- **done** A movie or one-episode show no longer plays `bingeCount` times.
- **done** A failed automatic advance retries or stops TV properly instead of
  leaving it "on air" with nothing scheduled; Cinemeta calls time out.
- **done** A slow, superseded advance can't cancel the live episode's timers.
- **done** mpv failing to open a stream (exit 1–3) is reported, so the next
  episode starts in seconds, not after a whole episode.
- **done** Stop or Next during a switch can't save the old episode's position
  under the new one, and an old player's "ended" can't skip the new pick.
- **done** Only Nightscreen's own mpv is checked and stopped, not every mpv.
- **done** Store writes share one queue, are fsynced, and a corrupt store is
  moved aside instead of breaking every request.
- **done** Timers come back after a server restart; paused or long episodes
  aren't cut off by the 90-minute cap; "2h 10min" runtimes parse.

Security
- **done** PIN guesses are counted before the body is read (no burst bypass),
  with a growing wait after five wrong tries; the desktop app and the `anime`
  command can't be locked out. (Counted for all devices together: Next gives
  no trustworthy per-device address.)
- **done** Wi-Fi access is off by default (loopback only). Turning it on in
  the settings needs a PIN, stored as a salted scrypt hash; only the desktop
  window can change it, so a phone can't switch it on or reset the PIN.
- **done** Requests must name a host Nightscreen knows (localhost, its LAN
  addresses, `<hostname>.local`), which stops DNS-rebinding attacks.
- **done** Addon URLs: http only for local addons on request, no private or
  metadata addresses, redirects checked, generic errors; addon keys redacted
  in the API and logs; store and logs readable by the owner only.
- **done** Safer unlock redirect, exact-origin navigation in the desktop
  window, stream fields validated, no token in process lists, security
  headers (no framing).

Speed and memory
- **done** Static grain instead of a full-page animation (was a full CPU core
  under software rendering).
- **done** Polling pauses in hidden tabs and on locked phones; the panel no
  longer re-renders every second; one mpv connection per player poll.
- **done** Closing to the tray destroys the window (about 125–200 MB less RAM);
  the tray menu rebuilds only when something changes.
- **done** Smaller install: one language pack, compressed server bundle, no
  old build output inside new builds.

Desktop app
- **done** The server dies with the app and is never reused across versions;
  every way of quitting stops playback; Windows "Start at login" shows its
  real state; Linux without a tray quits on close instead of hiding.
- **done** deb dependencies fixed for current Ubuntu and Debian.

Usability
- **done** Works at 320 px wide; visible focus everywhere; labelled fields;
  screen-reader announcements for what's playing; reduced motion respected.
- **done** First run tells you what to fix before Start; mock mode says so;
  lost connection and failed lookups say what happened and offer a retry.
- **done** Clearer wording across the panel and remote.

Project
- **done** CI runs tests on Linux, macOS and Windows; type-checks a fresh
  clone; Dependabot; `shadcn` moved to dev dependencies (clears the production
  audit).
- **done** README troubleshooting and FAQ, CONTRIBUTING, SECURITY, issue
  templates, accurate `.env.example`, project rules in AGENTS.md.

## Now: features (small, high value)

1. **done** **Smart shuffle.** Remembers when each episode last played (the
   newest 200 per show) and favours ones that never played or haven't in a
   while; a show's last few picks sit out, so short shows stop repeating.
   Only episodes mpv really opened count.
2. **done** **Per-show settings.** Seasons (a range or a list), in order or
   random, and episodes in a row, per show, from a settings row on the shelf
   or `PATCH /api/shows/<id>`; unset means "follow Behavior".
3. **done** **Not this one.** Skip (doesn't count as watched), never pick this
   episode again, or turn the show off, from the panel and the remote
   (`POST /api/tv` actions `skip`, `never`, `drop-show`). The never list can
   be cleared from the show's settings.
4. **done** **Up next.** About a minute before the end (by mpv's own position
   and length), mpv shows the next pick for six seconds, and the advance plays
   that same pick. A Behavior toggle, on by default.
5. **done** **Discord status (opt-in).** Show, episode and time left as Rich
   Presence, from a Behavior toggle; needs your own Discord application id
   (`NIGHTSCREEN_DISCORD_CLIENT_ID`). Cleared when TV mode stops or playback
   fails.

## Next (bigger)

1. **done** **Anime ID mapping.** IMDb ↔ MAL/AniList ids from Kometa's
   Anime-IDs list, cached daily (through Cinemeta's TVDB id for shows the list
   doesn't name by IMDb id). Everything below needs it.
2. **done** **Skip openings, endings and recaps** as mpv chapters, with a
   Behavior choice (off, a skip prompt, or automatic) and a "Skip intro" key
   on the remote and the panel. Timestamps come from AniSkip and need a MAL
   mapping, so some shows and episodes won't have them.
3. **done** **Skip filler** using Jikan's filler and recap flags. *S after 1*
4. **done** **Channels.** Named picks of shows from the shelf ("Comfy",
   "Action", "Movie night") with their own episodes in a row, order and
   specials (a show's own settings still win), switchable from the panel, the
   tray and the remote. The episode on keeps playing and the next pick comes
   from the new channel, or *Switch now*. Exported and imported with the
   shelf. Still to do: time-slot schedules per channel (see *Later*).
5. **Tracker sync (opt-in).** Trakt scrobbling and AniList progress. In random
   mode, record history only so lists don't jump around. *M*
6. **done** (local folders) **Your own library as a source.** Folders of your
   own files are checked before any addon and play with no addons and no
   Stremio: names are matched to the shelf (fansub, scene and
   `Season N/` layouts, absolute numbers placed through Cinemeta's episode
   list, films by name and year), scans are cached and capped, and links
   never lead outside the folder. Still to do: **Jellyfin** as a source, and
   AniList romaji/English names stored on shelf rows (the `aliases` field is
   read but nothing fills it yet). *M*
7. **Phone pairing.** Bind to this computer only by default; turning on the
   phone remote opens the LAN and shows a QR code with a one-time pairing
   token. *M*

## Known gaps (found in review, not fixed yet)

- A channel switch that lands while Next is still choosing lets one episode
  from the old channel play.
- A prefetched or announced pick isn't re-checked against settings changed
  after it was picked (filler, local only, a channel's specials setting).
- Shows that map to one AniDB entry with no season info look up S5E3 as
  episode 3, so filler flags and skip times can be wrong there.
- A broad folder source is walked again every 10 minutes; the walk caps files
  and depth but not the number of folders.
- Small UI rough edges: a failed sources save leaves the unsaved list showing,
  a folder can say "scanning" after the checks stop, and the channel list stays
  open and empty after deleting the last channel.

## Later

- Time-slot schedules and a TV guide, like Tunarr. *L*
- Bumpers between episodes (idents, OP/ED reels). *M*
- Watch together through Syncplay. *L*
- M3U/XMLTV output so IPTV apps can tune in. *L*
- Chromecast, through Stremio's transcoding. *L*
- Auto-update (needs signing on macOS and Windows). *M*

## Before publishing (owner's decisions)

- Choose a license and add `LICENSE` plus third-party notices (Next.js,
  React, lucide, and the OFL text for the Jersey 25 and JetBrains Mono fonts).
- Remove the built-in Torrentio entries and ship with no stream sources.
- Rename the repo away from "stremio" and add "Not affiliated with Stremio".
- Set a real maintainer address for the deb (it is a placeholder today).
- Check git history for personal email addresses before the repo goes public.
- Decide whether to keep committing `data/top-anime-cache.json` (AniList data).
- Code signing for Windows and macOS, if the warnings on first launch matter.

## Not doing

- Bundled scrapers or default piracy sources: legal and takedown risk.
- Downloading or managing a library: Sonarr and Jellyfin do this well.
- Our own transcoding: Stremio's server already does it.
- Internet exposure or cloud accounts: use a VPN.
- Native mobile apps: the web remote installs as an app already.
- Acting as a DLNA renderer: little demand for a lot of work.
