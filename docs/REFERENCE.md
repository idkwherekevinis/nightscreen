# Nightscreen reference

Full manual for configuration, local-file naming, Stremio addons, the phone remote, the Linux `anime` CLI and systemd unit, API routes, and troubleshooting. The short overview is in the [README](../README.md). Brand assets live in [`docs/assets/`](assets/).

Hands-off anime TV for a laptop and a second screen, on **Linux, macOS and Windows**.

You keep a shelf of shows. Nightscreen picks what to play next, finds it in your own folders of video files or through Stremio addons, plays it fullscreen in **mpv** with English subtitles on, keeps the laptop awake, and moves to the next episode when one ends. You don't have to touch the remote.

Nightscreen is ambient background TV for a second screen — background noise, aesthetics, and vibes — not an active watch tracker or airing-season planner.

## What you need

- Linux with a desktop session (X11 or Wayland), macOS, or Windows 10 or later
- [mpv](https://mpv.io/) — plays the episodes. Linux: your package manager. macOS: `brew install mpv`. Windows: a build from [mpv.io/installation](https://mpv.io/installation/) or `scoop install mpv`. If mpv lives somewhere unusual, set `NIGHTSCREEN_MPV` to the program's full path.
- [Stremio](https://www.stremio.com/) desktop, only for Stremio addons — Nightscreen uses its local streaming server on port 11470 and starts it if needed. Playing [your own files](#play-your-own-files) needs neither Stremio nor addons.
- To run from source: [Node.js](https://nodejs.org/) 20 or newer. The desktop app brings its own.
- Optional, Linux: `jq` (nicer output from the `anime` command), `xdotool`

Only add stream addons and sources you're allowed to use.

## Desktop app

Nightscreen also comes as a desktop app for Linux, macOS and Windows: it runs the server for you, opens the panel in its own window and sits in the tray (the menu bar on a Mac) with **Start TV**, **Next episode**, **New show**, a **Channel** menu, **Stop TV**, the phone remote address and **Start at login**. Closing the window keeps it playing in the background; **Quit Nightscreen** in the tray stops everything.

Build it on the system you want it for:

```bash
npm install
npm run desktop:dist
```

| System | What you get in `dist-desktop/release/` | How to install |
| --- | --- | --- |
| Linux | `Nightscreen-<version>-x86_64.AppImage` and a `.deb` | AppImage: `chmod +x` it and open it. `.deb`: `sudo apt install ./nightscreen_*.deb`, which also installs mpv and curl. |
| Windows | `Nightscreen-Setup-<version>-x64.exe` | Run the installer. It isn't signed, so Windows SmartScreen asks first: **More info**, then **Run anyway**. Allow Nightscreen on private networks when the firewall asks, so the phone remote can reach it. |
| macOS | `Nightscreen-<version>-arm64.dmg` (Apple silicon) and `-x64.dmg` (Intel), plus `.zip` copies | Drag Nightscreen to Applications. It isn't notarized, so the first time, open it, then go to **System Settings → Privacy & Security** and choose **Open Anyway**. |

You still need mpv, and Stremio (for its streaming server) if you use addons; the Setup card tells you what's missing and how to get it on your system. The app keeps your shelf and settings in your user folder, starting from `data/default-shelf.json`:

- Linux: `~/.config/Nightscreen/data`
- macOS: `~/Library/Application Support/Nightscreen/data`
- Windows: `%APPDATA%\Nightscreen\data`

If a Nightscreen server is already running on port 3847 (for example the `anime` service), the app uses it instead of starting a second one.

On GNOME the tray icon needs the AppIndicator extension (Ubuntu has it already). Without a tray, closing the window quits the app, and opening Nightscreen again brings the window back.

To try the app from a checkout without packaging: `npm run desktop:prepare && npm run desktop`. The **Desktop build** workflow in GitHub Actions (run it by hand, or push a branch named `desktop-build/<anything>`) builds all three, starts the Linux build once to check that it runs, and keeps them as build files with a `SHA256SUMS` list for two weeks; it publishes nothing and signs nothing with a developer account.

### How playback differs by system

- **Linux** starts mpv through `scripts/mpv-play.sh`, as the user unit `nightscreen-mpv` when there is a user session (`systemctl --user status nightscreen-mpv`), keeps the computer awake with `systemd-inhibit`, and talks to mpv over a socket in `$XDG_RUNTIME_DIR`. The wrapper needs curl 7.55 or newer.
- **macOS** and **Windows** start mpv straight from the server and watch it close; macOS keeps awake with `caffeinate`, Windows with the system's own keep-awake setting. On Windows the remote talks to mpv over the pipe `\\.\pipe\nightscreen-mpv`.
- Everywhere, closing mpv yourself (q or the window's close button) stops TV mode and remembers where you were, and an episode that ends moves on to the next. If mpv can't open a stream, Nightscreen moves on to another episode within seconds.
- Nightscreen only checks and stops its own mpv, never another mpv window you have open.
- The `anime` command and the systemd service are Linux only. On macOS and Windows, use the desktop app (or `npm run dev` / `npm start`).

## Quick start (from source)

```bash
git clone https://github.com/idkwherekevinis/nightscreen.git ~/nightscreen
cd ~/nightscreen
npm install
npm run dev
```

Open [http://localhost:3847](http://localhost:3847), follow it to [nightscreen.wherekevin.is](https://nightscreen.wherekevin.is) and click **Connect**. Approve in the small window that opens. Then check the shelf and press **Start TV mode**. If your browser blocks the site from reaching this computer, use the local dashboard at `localhost:3847/local`.

### The `anime` command

`scripts/anime` runs Nightscreen as a background service so starting TV is one command:

```bash
ln -sfn "$(pwd)/scripts/anime" ~/.local/bin/anime

anime            # start TV mode (starts the server if it isn't running)
anime --setup    # open the control panel
anime --stop     # stop playback, keep the server warm
anime --off      # stop playback and shut the server down
anime --status
```

The first run installs a systemd user service (`nightscreen.service`) pointed at wherever this checkout lives. Without systemd it falls back to a plain background process with logs in `~/.local/state/nightscreen/server.log`.

## How it works

- **Shelf** — the shows and films Nightscreen may pick from (Cinemeta / IMDb ids). Search to add more, or pick from **Discover**: popular shows and films (Cinemeta) and anime (AniList), filtered by type and genre, sorted by popularity or newest.
- **Picking** — *random episodes* shuffles across the shelf; *continue then hop* watches a few episodes of one show in order, then switches. Show weights make favourites come up more often, and a hop never lands on the show that just played while another is on.
- **Smart shuffle** — Nightscreen remembers when each episode last played (the newest 200 per show). Random picks favour episodes that never played or haven't in a while, and a show's last few picks sit out, so short shows stop repeating.
- **Channels** — named picks of shows from your shelf ("Comfy", "Action", "Movie night"), each with its own episodes in a row, order and specials if you like. Switch from the panel, the phone remote or the tray; the episode on now keeps playing and the next one comes from the new channel. See [Channels](#channels).
- **Per-show settings** — the sliders button on a shelf row sets that show's seasons (`2`, `1-3`, `3+` or `1,3,5`), order (in order or random) and episodes in a row. "Same as Behavior" follows the panel-wide settings. API: `PATCH /api/shows/<id>` with `seasons`, `fromSeason`, `toSeason`, `order` (`"random"` or `"inOrder"`), `bingeCount` (1–12) or `excludedEpisodes`; `null` clears a setting.
- **Not this one** — on the panel and the phone remote: *Skip* plays something else without counting the episode as watched, *Never this episode* keeps it out of future picks (cleared from the show's settings), and *Turn off show* takes the show off the shuffle. API: `POST /api/tv` with `{ "action": "skip" | "never" | "drop-show", "episodeId": … }`.
- **Up next** — about a minute before an episode ends, mpv shows "Up next: Show · S2E5" for a few seconds, and that is the episode that plays next. Turn it off under Behavior.
- **Skip openings and endings** — for series, Nightscreen looks up the episode's opening, ending and recap times on [AniSkip](https://aniskip.com/) while the stream loads (waiting at most about 3 seconds) and marks them as chapters in mpv. *Show a skip prompt* (the default) shows "Press S to skip intro" in mpv and a **Skip intro** key on the phone remote and the panel's player bar while one is on screen; *Skip automatically* jumps past openings and recaps, and past endings that aren't right at the end of the file. Choose under Behavior. API: `POST /api/player` with `{ "action": "skip" }`.
- **Skip filler and recaps** — off by default. Turn on *Skip filler episodes* or *Skip recap episodes* under Behavior and shuffle leaves out episodes MyAnimeList marks that way, read from [Jikan](https://jikan.moe/) and cached in `data/cache/jikan/` (a week for airing shows, two months for finished ones). If the lookup is slow or fails, or would leave a show with nothing, every episode stays in.
- **Discord status** — opt-in: turn on **Show what's playing on Discord** under Behavior and Discord shows "Watching <app name>" with the show, `S1E4 · Episode title` and the time left. It needs your own Discord application id in `NIGHTSCREEN_DISCORD_CLIENT_ID` (see [Configuration](#configuration)) and the Discord desktop app running on the same computer. Nightscreen itself sends nothing over the network for this; it talks to the Discord app's local socket.
- **Your own files** — folders of your own anime are checked before any addon; a matching file plays straight away, with no addon and no Stremio. See [Play your own files](#play-your-own-files).
- **Playing** — otherwise streams come from the configured Stremio addons, are ranked (1080p, subbed releases first, cams last), prepared on Stremio's streaming server and opened in mpv. The next show hop is warmed up in the background so switching is quick. When `openOn` names a connected monitor (`GET`/`PUT /api/displays`), mpv opens fullscreen there; otherwise mpv picks. A missing monitor never blocks playback. Identical monitors get ` · <id>` on the label so they can be told apart.
- **Next episode** — when mpv reaches the end of the file it tells Nightscreen to move on. A backup timer based on the episode runtime covers the case where that signal never arrives; it waits while mpv is still open, so pausing doesn't skip the episode.
- **Controls** — Next, New show, Replay and Stop in the panel. Stop also cancels a stream that is still loading.
- **Share a shelf** — Export shelf downloads your shows as a file; Import shelf adds the shows from someone else's file and keeps yours. `data/default-shelf.json` can be imported too. The API is `GET /api/shelf` and `POST /api/shelf` with `{ "shelf": …, "mode": "merge" | "replace" }`.
- **Setup check** — the panel's Setup card checks for mpv, the Stremio streaming server, stream sources, shows on the shelf, a desktop session and curl, and says how to fix anything missing. The same report is at `GET /api/health`.
- **Stream sources** — the panel lists your folders (checked first) and the Stremio addons asked for streams. Turn them on or off, reorder them, remove them, or paste an addon's install or manifest link to add one (Nightscreen checks that it serves streams first). "Use the built-in addon list" goes back to the default addons and keeps your folders. Addons in `NIGHTSCREEN_STREAM_ADDONS` are always asked first.
- **Audio and subtitles** — choose the original audio with subtitles (the default) or English dub, set the original audio language (e.g. `jpn,ja`; empty uses each file's default track), turn subtitles off, and set subtitle languages in order (e.g. `spa,eng`). The choice also steers which release is picked: subbed releases for anime with original audio, dual-audio or dubbed ones for dub.
- **Closing the player** — pressing `q` or closing the mpv window stops TV mode, the same as Stop, rather than jumping to the next episode.
- **Resume** — Stop (or the sleep timer, or closing the player) remembers where the episode was, and the next Start picks it up a few seconds earlier. Points in the first minute or last two minutes are skipped, and anything older than three days starts fresh.
- **Sleep timer** — stop after this episode, or after 30 minutes, 1 hour or 2 hours. It's on the panel and the phone remote, and survives a restart of the app.
- **Phone remote** — open `http://<laptop-ip>:3847/remote` on your phone (the panel shows the address) for big buttons: pause/play, skip back 10 s or ahead 30 s, volume, skip intro (while one is on screen), next episode, new show, not this one, start and stop, a channel switcher once you have channels, and, on Linux with niri, a **Turn screen off / on** key. It talks to mpv over its IPC socket. You can add it to your home screen.
- **Screen off from the remote** — on Linux with [niri](https://github.com/YaLTeR/niri), the phone remote can turn the monitors off and back on (`niri msg action power-off-monitors` / `power-on-monitors`), behind the same PIN as the other controls. Turning the screen off pauses mpv if it was playing; the screen coming back on resumes it, but only what the screen-off paused. The monitors' real state is read from `/sys/class/drm`, so waking the screen with the mouse or keyboard shows up on the remote and resumes playback too (on the next poll of the remote or panel). Nightscreen finds niri's socket in `$XDG_RUNTIME_DIR` when run from a systemd service. Elsewhere the key is hidden. API: `GET /api/screen`, `POST /api/screen` with `{ "action": "off" | "on" }`.
- **Phone remote and PIN** — Nightscreen listens on this computer only until you turn on **Phone remote** in the settings. Turning it on needs a PIN (stored as a salted hash, never shown again), and every other device on your Wi-Fi must enter it once. Only the desktop window on the computer can change the setting or the PIN. The desktop app and `npm run start` / `npm run dev` (what the systemd service runs) restart the server themselves to apply a change. The `anime` command and the mpv wrapper get through with a private token the server keeps in `data/.internal-token`. After five wrong tries, each further try waits longer (1 minute, doubling up to an hour), counted for all devices together.
- **Tailscale** — leave Nightscreen bound to loopback and put HTTPS in front with Tailscale Serve, for example `tailscale serve --bg 3847`. That publishes `https://<machine>.<tailnet>.ts.net` and proxies to `127.0.0.1:3847`. Add the name to `NIGHTSCREEN_ALLOWED_HOSTS` (`*.ts.net` is enough for MagicDNS names). Set a PIN: a request whose Host is not `localhost`, `127.0.0.1` or `::1` must enter it, even though the process is still on loopback. Open `https://<machine>.<tailnet>.ts.net` (or `/remote`) from a device on the tailnet.
- **Stay awake** — the laptop doesn't sleep while TV mode is on (see *How playback differs by system*).

## Channels

A channel is a named pick of shows from your one shelf, like "Comfy", "Action" or "Movie night". **Everything** is always there: every show that is on, with Behavior as it is, which is how Nightscreen picks without channels.

- **Make one** with **+ New channel** at the top of the panel: give it a name (up to 40 characters), tick its shows, and if you like open **Channel settings** to give it its own episodes in a row, order (in order or random) and whether to skip specials. Up to 20 channels; **Edit channels** renames, changes or deletes them. A show can be in several channels, and its shelf row shows them as tags.
- **Pick one** from the chips at the top of the panel (arrow keys move between them, Space or Enter picks), the **Channel** list on the phone remote, or the tray's **Channel** menu. While TV mode runs, the episode on now plays to its end and the next pick comes from the new channel; **Switch now** starts the new channel straight away, as Next does.
- **What still applies:** a show has to be on, on the shelf, to play, and a channel with no show turned on can't be picked. Settings go from the show's own, to the channel's, to Behavior. Deleting the channel that is on goes back to Everything; deleting a show takes it out of every channel.
- **Export shelf** includes your channels, and **Import shelf** adds channels whose names you don't have yet (shows that aren't on your shelf are left out of them).

API: `POST /api/channels` with `{ "name", "showIds"?, "bingeCount"?, "order"?, "skipSpecials"? }` makes one (show ids are IMDb ids of shows on the shelf); `PATCH /api/channels/<id>` changes any of those (`null` clears a setting); `DELETE /api/channels/<id>` deletes one; `GET /api/channels` lists them with `activeChannelId` (they're in `GET /api/status` too). `POST /api/tv` with `{ "action": "channel", "channelId": "<id>" | null, "now"?: true }` switches (`null` is Everything).

## Play your own files

Point Nightscreen at a folder of anime you own (ripped discs, purchases, downloads you're allowed to keep) and it plays from there. No addons, no Stremio, no streaming server: just mpv and your files. This is the fully legal setup.

1. Under **Stream sources → Your folders**, type the folder's full path (`/home/you/Anime`, `/Volumes/NAS/Anime`, `D:\Anime`) and press **Add a folder**. Nightscreen checks that it exists and can be read.
2. The row shows how many videos it found and how many it matched to your shelf (`Folder · /home/you/Anime · 340 videos, 312 matched to your shelf`), with the shows it found.
3. Add the shows to your shelf as usual (search or Discover). Their episodes are matched by name.
4. Optional: turn off the addons you don't want, or turn on **Only pick episodes I have as files** so shows you have locally only pick those episodes. With no addon turned on, only episodes you have as files are picked, and shows without any are passed over.

Folders are checked first, in the order listed; addons are asked only when no file matches. The Setup check passes with only folders, and the Stremio check becomes a warning instead of a failure.

**Naming that works.** Put each show in a folder named after it (the name Nightscreen shows on the shelf, or the part before a colon: `Frieren` for *Frieren: Beyond Journey's End*). Inside, any of these is understood:

| File or path | Read as |
| --- | --- |
| `[SubsPlease] Frieren - 12 (1080p) [ABCD1234].mkv` | Frieren, episode 12 |
| `One.Piece.S01E004.1080p.WEB.x264.mkv` | One Piece, season 1 episode 4 |
| `Vinland Saga/Season 2/Vinland Saga S02E03.mkv` | season 2 episode 3 |
| `Vinland Saga/Season 2/Episode 04.mkv` | season 2 episode 4 (show and season from the folders) |
| `Cowboy Bebop 1x05.mkv`, `Monster Ep 04.mkv`, `Monster E04.mkv` | the numbers you'd expect |
| `Attack on Titan - 75.mkv` | the 75th regular episode, placed in its season with Cinemeta's episode list |
| `[Group] Show Name 2nd Season - 03.mkv`, `Show Name S2 - 03.mkv` | season 2 episode 3 |
| `Your Name (2016).mkv` | the film *Your Name.* (the year must match when both have one) |

Group tags, resolution, codecs and brackets are ignored. Openings, endings, samples, trailers and `Extras` folders are skipped; a `Specials` folder is season 0. Several copies of one episode: the best one by the same rules as addon streams (1080p, your audio choice) wins.

**Limits and safety.** Videos are `.mkv .mp4 .m4v .avi .webm .mov .ts .m2ts`. A scan goes six folders deep and stops at 20 000 videos. Links are followed only when they point inside the folder, and hidden files are skipped. Folders are scanned again in the background when they change or every 10 minutes; **Rescan** does it now. mpv is handed a local path only when it came from a folder scan, never from an addon. The folder paths show in the panel and `GET /api/sources` (protected by the PIN, if set).

API: `POST /api/sources` with `{ "kind": "folder", "path": "/home/you/Anime" }` adds a folder, `{ "rescan": true }` scans again; `PUT /api/sources` takes folder rows (`{ "kind": "folder", "id" | "path", "enabled" }`) alongside addon rows. `GET /api/sources` lists per-folder counts under `folders`.

## Your shelf and settings

State lives in `data/store.json` (not committed). On a fresh checkout it's created from `data/default-shelf.json`, which holds the shelf and playback settings this repo ships with. To make your own default, edit that file and delete `data/store.json`. If `store.json` ever gets damaged, Nightscreen keeps it as `store.json.corrupt-<time>` and starts again from the default.

## Configuration

Copy `.env.example` to `.env.local` and adjust:

| Variable | Default | What it does |
| --- | --- | --- |
| `NIGHTSCREEN_MOCK` | `0` | `1` logs launches instead of opening mpv (UI work, headless boxes) |
| `NEXT_PUBLIC_NIGHTSCREEN_DISPLAYS_MOCK` | — | Dev/QA only. `two`, `one`, `disconnected`, `empty`, `long`, or `error` fills Settings → **Open on** with mock displays so the row can be checked without the displays API. Restart the panel after changing it |
| `TMDB_API_KEY` | — | Hosted Cloudflare Worker only. Set this secret with `npx wrangler secret put TMDB_API_KEY` from `hosted/`, using a TMDB v3 API key or v4 read token. The Worker caches season dates and search results for 24 hours. Don’t put this secret in `.env.local`. |
| `NIGHTSCREEN_STREAM_ADDONS` | — | Comma-separated Stremio addon base URLs to ask for streams, tried first |
| `NIGHTSCREEN_TORRENTIO_URL` | built-in | Replaces the first built-in addon URL |
| `NIGHTSCREEN_STREAM_SERVER` | `http://127.0.0.1:11470` | Stremio streaming server |
| `NIGHTSCREEN_STREAM_SERVER_HEAP_MB` | half your memory, 2048–4096 | Memory limit for Stremio's streaming server when Nightscreen starts it |
| `NIGHTSCREEN_PORT` | `3847` | Port the `anime` command and the mpv wrapper talk to |
| `NIGHTSCREEN_MPV_SOCKET` | `$XDG_RUNTIME_DIR/nightscreen-mpv.sock` (Windows: `\\.\pipe\nightscreen-mpv`) | mpv IPC socket used by the remote |
| `NIGHTSCREEN_MPV` | found on PATH | Full path to the mpv program, when it isn't found by itself |
| `NIGHTSCREEN_STREMIO` | found on PATH | Full path to the Stremio program, when it isn't found by itself |
| `FFMPEG_BIN` | found on PATH | Full path to ffmpeg, used to extract embedded ASS subtitles and, on legacy Stremio, plain-text WebVTT |
| `FFPROBE_BIN` | found on PATH | Full path to ffprobe, used to list MKV subtitle and font streams |
| `NIGHTSCREEN_ALLOWED_HOSTS` | — | Comma-separated extra host names the server answers to, such as a Tailscale name or a reverse proxy (`*.example.net` wildcards work). For Tailscale Serve use `*.ts.net` or the machine's `*.ts.net` name. `localhost`, the computer's LAN addresses and its name (also with `.local`, `.lan`, `.home` or `.home.arpa`) always work |
| `NIGHTSCREEN_ALLOW_LOCAL_ADDONS` | `0` | `1` lets you add addons on `http://` and on private-network addresses (an addon you run yourself). Addons set in `NIGHTSCREEN_STREAM_ADDONS` or `NIGHTSCREEN_TORRENTIO_URL` may always be local |
| `NIGHTSCREEN_DATA_DIR` | `./data` | Where the shelf, settings and log are kept (the desktop app uses your user folder, see above) |
| `NIGHTSCREEN_DEV` | `0` | `1` makes the systemd service run `next dev` (hot reload) instead of the production build |
| `NIGHTSCREEN_DESKTOP` | — | Set to `1` by the desktop app for its server. Don't set it yourself |
| `NIGHTSCREEN_DISCORD_CLIENT_ID` | — | Your Discord application's id, for the **Show what's playing on Discord** setting (off without it). Create an application at the [Discord Developer Portal](https://discord.com/developers/applications) and copy its **Application ID**; the application's name is what Discord shows after "Watching", so call it something like Nightscreen. The desktop app reads it from the environment it was started in |
| `NIGHTSCREEN_DISCORD_IMAGE_KEY` | — | Optional: the name of an image uploaded under the Discord application's **Rich Presence → Art Assets**, shown as the large picture |

## Development

| Command | What it does |
| --- | --- |
| `npm run dev` | Dev server on port 3847 (`127.0.0.1`, or `0.0.0.0` with Phone remote on) |
| `npm run build` | Production build |
| `npm start` | Production server on port 3847 (`127.0.0.1`, or `0.0.0.0` with Phone remote on) |
| `npm test` | Unit tests (vitest) |
| `npm run lint` | ESLint |
| `npm run typecheck` | Generates Next's route types, then runs `tsc` |

Run with `NIGHTSCREEN_MOCK=1 npm run dev` (or turn on **Mock launches** in the panel) to work on the UI without mpv or Stremio.

To screenshot **Open on** without the displays API: `NEXT_PUBLIC_NIGHTSCREEN_DISPLAYS_MOCK=two NIGHTSCREEN_MOCK=1 npm run dev` (also `one`, `disconnected`, `empty`, `long`, or `error`). Open [localhost:3847/local](http://localhost:3847/local), then Settings.

The app is a long-running local Node process (`next dev` / `next start`), not a serverless deployment: it keeps timers, spawns mpv and writes to `data/`.

Activity is logged to `data/nightscreen.log`. The desktop app writes `nightscreen.log` and `server.log` in its data folder (see *Desktop app*).

## API routes

Routes that change state call `rejectCrossSite` first. With Phone remote on, other devices also need the PIN (or the internal token the `anime` command and desktop window use).

| Method | Path | What it does |
| --- | --- | --- |
| `GET` | `/api/status` | Panel state: shelf, policy, now playing, channels (addon URLs redacted) |
| `GET` | `/api/health` | Setup check: mpv, Stremio streaming server, sources, shelf, desktop session, curl |
| `GET` | `/api/search?q=` | Search Cinemeta for shows and films to add |
| `GET` | `/api/discover` | Popular titles. Query: `type` (`all` \| `anime` \| `series` \| `movie`), `genre`, `sort` (`popular` \| `year`), `limit` |
| `GET` | `/api/shows` | Shows on the shelf |
| `POST` | `/api/shows` | Add a show: `{ "imdbId": "tt1234567" }` |
| `PATCH` | `/api/shows/<id>` | Per-show settings: `seasons`, `fromSeason`, `toSeason`, `order` (`"random"` or `"inOrder"`), `bingeCount` (1–12), `excludedEpisodes`, `enabled`, `weight`. `null` clears a setting |
| `DELETE` | `/api/shows/<id>` | Remove a show from the shelf and every channel |
| `GET` | `/api/shelf` | Download the shelf (and channels) as a file |
| `POST` | `/api/shelf` | Import a shelf: `{ "shelf": …, "mode": "merge" \| "replace" }` |
| `GET` | `/api/channels` | Channels and `activeChannelId` (`null` is Everything) |
| `POST` | `/api/channels` | Make a channel: `{ "name", "showIds"?, "bingeCount"?, "order"?, "skipSpecials"? }` |
| `PATCH` | `/api/channels/<id>` | Change a channel (`null` clears a setting) |
| `DELETE` | `/api/channels/<id>` | Delete a channel |
| `GET` | `/api/sources` | Folders and addons, plus per-folder counts under `folders` |
| `POST` | `/api/sources` | Add an addon `{ "url" }`, add a folder `{ "kind": "folder", "path" }`, or `{ "rescan": true }` |
| `PUT` | `/api/sources` | Replace the source list (toggle, reorder, remove): `{ "sources": [...] }` |
| `DELETE` | `/api/sources` | Restore the built-in addon list; folders stay |
| `GET` | `/api/policy` | Playback settings (Behavior) |
| `PUT` | `/api/policy` | Update Behavior |
| `POST` | `/api/tv` | TV actions: `start`, `stop`, `next`, `skip-show`, `replay`, `ended`, `closed`, `failed`, `sleep`, `skip`, `never`, `drop-show`, `channel` |
| `GET` | `/api/player` | Position, pause state and volume of mpv, or of the browser session (`null` when nothing is open) |
| `POST` | `/api/player` | Player actions: `{ "action": "pause" \| "seek" \| "volume" \| "skip", "value"? }` |
| `GET` | `/api/playback` | Who holds playback: `{ target, device? }` and browser `phase` |
| `GET` | `/api/playback/events` | SSE of playback status (`event: playback`) |
| `POST` | `/api/playback` | Takeover: `{ "target": "mpv" \| "browser", "device"? }` |
| `POST` | `/api/stream/probe` | Browser codec probe for the current launch |
| `POST` | `/api/stream/audio` | HLS audio change: restart conversion at the current position |
| `POST` | `/api/stream/report` | Browser heartbeat / ended / failed / closed |
| `GET` | `/api/stream/commands` | Commands queued for the browser session |
| `GET` | `/api/stream/<launchId>/direct` | Range proxy of the current torrent or addon stream |
| `GET` | `/api/stream/<launchId>/file` | Range read of the current local library file |
| `GET` | `/api/stream/<launchId>/hls/…` | HLS playlists, segments, ASS subtitles and fonts |
| `GET` | `/api/screen` | Whether monitors are on, and whether Screen off paused playback (Linux + niri) |
| `POST` | `/api/screen` | `{ "action": "off" \| "on" }` |
| `GET` | `/api/displays` | Connected monitors and `openOn` (`null` is automatic) |
| `PUT` | `/api/displays` | `{ "openOn": "<id>" \| null }` — which monitor mpv opens on |
| `GET` | `/api/access` | Phone remote on/off, whether a PIN is set, LAN addresses |
| `PUT` | `/api/access` | Turn Phone remote on or off and set the PIN (desktop window / this computer only) |
| `POST` | `/api/unlock` | Enter the PIN: `{ "pin": "…" }` |

`POST /api/tv` with `{ "action": "skip" | "never" | "drop-show", "episodeId": … }` is *Not this one*. `{ "action": "channel", "channelId": "<id>" | null, "now"?: true }` switches channel (`null` is Everything). `{ "action": "sleep", "value": minutes | "episode" | null }` sets the sleep timer.

## Troubleshooting

The panel's Setup card (and `GET /api/health`) checks most of this for you and says what to fix.

| Problem | What to do |
| --- | --- |
| mpv not found | Linux: install it with your package manager (`sudo apt install mpv`). macOS: `brew install mpv`. Windows: `scoop install mpv` or a build from [mpv.io](https://mpv.io/installation/). If it's installed somewhere unusual, set `NIGHTSCREEN_MPV` to the program's full path. The macOS app also looks in `/opt/homebrew/bin` and `/usr/local/bin`. |
| A file in my folder isn't found | Check the folder row's counts, then the name: the show's folder or file name should be the show's name on the shelf (or the part before a colon), followed by an episode number as in [Play your own files](#play-your-own-files). Press **Rescan** after renaming. |
| Stremio streaming server doesn't answer | Only needed for addons. Nightscreen needs Stremio's server on `http://127.0.0.1:11470`. Open the Stremio desktop app once and leave it running, then check that the address opens in a browser. If your server runs elsewhere, set `NIGHTSCREEN_STREAM_SERVER`. |
| Stremio's streaming server crashes after a while ("heap out of memory") | Nightscreen now removes old torrents from the server as it goes (it keeps the episode on now and the next couple), frees them all on Stop, and starts the server with more memory when it starts it itself (`NIGHTSCREEN_STREAM_SERVER_HEAP_MB`). If the server still dies mid-episode, Nightscreen starts it again and picks the episode up about where it was, twice at most. A server the Stremio app started keeps the app's own limit, so quit Stremio and let Nightscreen start it if crashes continue. |
| mpv opens but the picture never comes | Usually a torrent with no one sharing it. If mpv shows nothing for 90 seconds, Nightscreen tries the episode's next stream, and after two tries moves on to another episode. A torrent that stalled stays out of picks for 6 hours, so a season or series pack with no peers isn't chosen again on Next. |
| The picture freezes partway through an episode | The torrent stopped sending data and mpv is waiting for more. If mpv waits at the same spot for 2 minutes (and you didn't pause it), Nightscreen marks that torrent as stalled and picks the episode up about 10 seconds before the freeze on another stream. After two tries it moves on to another episode. |
| Episodes keep getting skipped with "no playable stream", or TV mode waits and says the streaming server is taking too long | Stremio's streaming server gets 45 seconds to open each torrent. A torrent that times out twice stays out of picks for 6 hours. When three opens in a row time out, the server is the problem rather than the torrents, so Nightscreen frees the torrents it opened there and tries the same episode again after 1, 3, 5 and 10 minutes, and only stops TV mode after that. This tends to happen after Stremio has run for many hours; restarting Stremio clears it. |
| No tray icon on GNOME | Install and turn on the AppIndicator extension (Ubuntu has it already). Without a tray, closing the window quits Nightscreen. |
| The AppImage won't open on Ubuntu 24.04 | It needs FUSE 2: `sudo apt install libfuse2t64`. Or install the `.deb` instead. |
| Windows or macOS won't open the app the first time | The builds aren't signed. See the SmartScreen and Gatekeeper steps under [Desktop app](#desktop-app). |
| The phone can't reach the remote | Put the phone on the same Wi-Fi as the computer (not a guest network). On Windows, allow Nightscreen on private networks when the firewall asks; on macOS, allow incoming connections. Use the address the panel shows. To reach it by a Tailscale name or through a reverse proxy, add that name to `NIGHTSCREEN_ALLOWED_HOSTS`. For Tailscale Serve, use `*.ts.net` (see **Tailscale** above) and set a PIN. |
| Something else | Look in the log (above) and [open an issue](https://github.com/idkwherekevinis/nightscreen/issues/new/choose). |

## FAQ

**Where do the streams come from?** From your own folders and the Stremio addons you add under Stream sources. Nightscreen hosts nothing, and only asks those addons and Stremio's streaming server on your computer (plus Cinemeta for show details, AniList for popular anime in Discover, and the skip-time lookups below). Only use addons and sources you're allowed to stream.

**Where do the skip times come from?** From [AniSkip](https://aniskip.com/), a free community database of opening, ending and recap timestamps, looked up by MyAnimeList id. Nightscreen maps the show's IMDb id to MyAnimeList with [Kometa's Anime-IDs list](https://github.com/Kometa-Team/Anime-IDs) (downloaded at most once a day into `data/cache/`). Shows without that mapping, or episodes nobody has timed yet, play without skips, and a release cut differently from the one that was timed can skip at the wrong moment, which is why *Show a skip prompt* is the default. Set **Skip openings and endings** to *Off* under Behavior and neither is asked.

**Is it safe on public Wi-Fi?** It's made for a home network. Nightscreen only listens on your Wi-Fi when you turn on Phone remote, and then asks for a PIN. On public or shared Wi-Fi, leave it off. Don't put it on the internet; use a VPN such as Tailscale to reach it from elsewhere.

**Does it work without Stremio?** Yes, with your own files: add a folder under Stream sources and turn the addons off (see [Play your own files](#play-your-own-files)). Stremio's streaming server is only needed to turn addon results into something mpv can play.

## Security

The server listens on this computer only (port 3847) until you turn on Phone remote, which needs a PIN. With it on, anyone on your Wi-Fi who knows the PIN can use the panel and the remote, start and stop playback and change your shelf. Tailscale Serve can proxy a `*.ts.net` HTTPS name to loopback; set a PIN, because those requests are not treated as local. To report a security problem, see [SECURITY.md](../SECURITY.md).

## Contributing

Bug reports and pull requests are welcome. See [CONTRIBUTING.md](../CONTRIBUTING.md) for setup, tests and style.

## Roadmap

What's planned, and what isn't, is in [ROADMAP.md](../ROADMAP.md).
