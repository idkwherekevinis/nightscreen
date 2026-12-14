# Nightscreen

Hands-off anime TV for a **Linux laptop + external monitor**.

You keep a shelf of shows. Nightscreen picks what to play next, finds a stream through Stremio addons, plays it fullscreen in **mpv** with English subtitles on, keeps the laptop awake, and moves to the next episode when one ends. You don't have to touch the remote.

## What you need

- Linux with a desktop session (X11 or Wayland)
- [Node.js](https://nodejs.org/) 20 or newer
- [mpv](https://mpv.io/) — plays the episodes
- [Stremio](https://www.stremio.com/) desktop — Nightscreen uses its local streaming server on port 11470 and starts it if needed
- Optional: `jq` (nicer output from the `anime` command), `xdotool`

Only add stream addons and sources you're allowed to use.

## Desktop app

Nightscreen also comes as a Linux desktop app: it runs the server for you, opens the panel in its own window and sits in the tray with **Start TV**, **Next episode**, **New show**, **Stop TV**, the phone remote address and **Start at login**. Closing the window keeps it playing in the background; **Quit Nightscreen** in the tray stops everything.

Build it from a checkout:

```bash
npm install
npm run desktop:dist      # makes dist-desktop/release/Nightscreen-<version>-x86_64.AppImage and a .deb
```

- **AppImage**: make it executable (`chmod +x Nightscreen-*.AppImage`) and open it. Nothing to install.
- **.deb** (Debian, Ubuntu, Mint): `sudo apt install ./dist-desktop/release/nightscreen_*.deb` also installs mpv and curl.

You still need mpv and Stremio (for its streaming server); the Setup card tells you what's missing. The app keeps your shelf and settings in `~/.config/Nightscreen/data`, starting from `data/default-shelf.json`. If the `anime` service is already running on port 3847, the app uses it instead of starting a second server.

On GNOME the tray icon needs the AppIndicator extension (Ubuntu has it already). Without a tray, closing the window quits the app, and opening Nightscreen again brings the window back.

To try the app from a checkout without packaging: `npm run desktop:prepare && npm run desktop`. There's also a **Desktop build** workflow you can run by hand in GitHub Actions; it keeps the AppImage and .deb as build files and publishes nothing.

## Quick start (from source)

```bash
git clone <your-repo-url> ~/code/stremio-anime-tv
cd ~/code/stremio-anime-tv
npm install
npm run dev
```

Open [http://localhost:3847](http://localhost:3847), check the shelf, and press **Start TV mode**.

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

- **Shelf** — the shows and films Nightscreen may pick from (Cinemeta / IMDb ids). Search to add more, or add from the **Top anime** list (from AniList).
- **Picking** — *random episodes* shuffles across the shelf; *continue then hop* watches a few episodes of one show in order, then switches. Show weights make favourites come up more often.
- **Playing** — streams come from the configured Stremio addons, are ranked (1080p, subbed releases first, cams last), prepared on Stremio's streaming server and opened in mpv. The next show hop is warmed up in the background so switching is quick.
- **Next episode** — when mpv reaches the end of the file it tells Nightscreen to move on. A backup timer based on the episode runtime covers the case where that signal never arrives; it waits while mpv is still open, so pausing doesn't skip the episode.
- **Controls** — Next, New show, Replay and Stop in the panel. Stop also cancels a stream that is still loading.
- **Share a shelf** — Export shelf downloads your shows as a file; Import shelf adds the shows from someone else's file and keeps yours. `data/default-shelf.json` can be imported too. The API is `GET /api/shelf` and `POST /api/shelf` with `{ "shelf": …, "mode": "merge" | "replace" }`.
- **Setup check** — the panel's Setup card checks for mpv, the Stremio streaming server, stream sources, shows on the shelf, a desktop session and curl, and says how to fix anything missing. The same report is at `GET /api/health`.
- **Stream sources** — the panel lists the Stremio addons asked for streams. Turn them on or off, reorder them, remove them, or paste an addon's install or manifest link to add one (Nightscreen checks that it serves streams first). "Use the built-in list" goes back to the defaults. Addons in `NIGHTSCREEN_STREAM_ADDONS` are always asked first.
- **Audio and subtitles** — choose Japanese with subtitles (the default) or English dub, turn subtitles off, and set subtitle languages in order (e.g. `spa,eng`). The choice also steers which release is picked: subbed releases for Japanese audio, dual-audio or dubbed ones for dub.
- **Closing the player** — pressing `q` or closing the mpv window stops TV mode, the same as Stop, rather than jumping to the next episode.
- **Resume** — Stop (or the sleep timer, or closing the player) remembers where the episode was, and the next Start picks it up a few seconds earlier. Points in the first minute or last two minutes are skipped, and anything older than three days starts fresh.
- **Sleep timer** — stop after this episode, or after 30 minutes, 1 hour or 2 hours. It's on the panel and the phone remote, and survives a restart of the app.
- **Phone remote** — open `http://<laptop-ip>:3847/remote` on your phone (the panel shows the address) for big buttons: pause/play, skip back 10 s or ahead 30 s, volume, next episode, new show, start and stop. It talks to mpv over its IPC socket. You can add it to your home screen.
- **PIN lock** — the panel listens on your home network, so anyone on the same Wi-Fi can open it. Set `NIGHTSCREEN_PIN` (in `.env.local`) and every page and API asks for that PIN once per device. The `anime` command and the mpv wrapper get through with a private token the server keeps in `data/.internal-token`. Five wrong tries in a minute pause further tries.
- **Stay awake** — `systemd-inhibit` keeps the laptop from sleeping while TV mode is on.

## Your shelf and settings

State lives in `data/store.json` (not committed). On a fresh checkout it's created from `data/default-shelf.json`, which holds the shelf and playback settings this repo ships with. To make your own default, edit that file and delete `data/store.json`.

## Configuration

Copy `.env.example` to `.env.local` and adjust:

| Variable | Default | What it does |
| --- | --- | --- |
| `NIGHTSCREEN_MOCK` | `0` | `1` logs launches instead of opening mpv (UI work, headless boxes) |
| `NIGHTSCREEN_STREAM_ADDONS` | — | Comma-separated Stremio addon base URLs to ask for streams, tried first |
| `NIGHTSCREEN_TORRENTIO_URL` | built-in | Replaces the first built-in addon URL |
| `NIGHTSCREEN_STREAM_SERVER` | `http://127.0.0.1:11470` | Stremio streaming server |
| `NIGHTSCREEN_PORT` | `3847` | Port the `anime` command and the mpv wrapper talk to |
| `NIGHTSCREEN_MPV_SOCKET` | `$XDG_RUNTIME_DIR/nightscreen-mpv.sock` | mpv IPC socket used by the remote |
| `NIGHTSCREEN_PIN` | — | When set, phones and browsers have to enter this PIN before they can use the panel or the remote |
| `NIGHTSCREEN_DATA_DIR` | `./data` | Where the shelf, settings and log are kept (the desktop app uses `~/.config/Nightscreen/data`) |
| `NIGHTSCREEN_PROD` | `0` | `1` makes the systemd service run the production build (`npm run build` first) |

## Development

| Command | What it does |
| --- | --- |
| `npm run dev` | Dev server on `0.0.0.0:3847` |
| `npm run build` | Production build |
| `npm start` | Production server on `0.0.0.0:3847` |
| `npm test` | Unit tests (vitest) |
| `npm run lint` | ESLint |

Run with `NIGHTSCREEN_MOCK=1 npm run dev` (or turn on **Mock launches** in the panel) to work on the UI without mpv or Stremio.

The app is a long-running local Node process (`next dev` / `next start`), not a serverless deployment: it keeps timers, spawns mpv and writes to `data/`.

Activity is logged to `data/nightscreen.log`.
