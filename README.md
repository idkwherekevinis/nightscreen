<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/nightscreen-banner-dark.svg">
  <img src="docs/assets/nightscreen-banner-light.svg" alt="Nightscreen">
</picture>

# Nightscreen

Ambient anime TV for a second screen — built for background noise, aesthetics, and vibes on **Linux, macOS, and Windows**.

You keep a shelf of comfort shows and mood channels. Nightscreen picks what to play next, finds it in your own video folders or through Stremio addons, plays it fullscreen in **mpv**, keeps the machine awake, and rolls straight into the next episode so the screen stays alive in the background without you touching a remote.

### What it is (and isn't)

- **Is:** low-friction background TV for a desk or side monitor — mood channels, smart shuffle, hands-off autoplay, sleep timer, and a phone remote when you want to skip or dim the screen.
- **Isn't:** an active sit-down watch tracker, airing-season planner, or Crunchyroll/MyAnimeList replacement. Keep it lightweight, zero-maintenance, and focused on vibes.

## What it does

- **Shelf and mood channels** — keep comfort shows on a shelf, group them into named channels ("Comfy", "Action", "Movie night"), and let smart shuffle pick the next episode.
- **Local folders and Stremio addons** — plays files from your own video folders first; otherwise asks the Stremio addons you add. Nightscreen hosts nothing.
- **Fullscreen mpv** — plays with your audio and subtitle choices, looks up [AniSkip](https://aniskip.com/) opening and ending times, and can skip filler or recap episodes.
- **Phone remote and sleep timer** — pause, skip, or stop from `http://<host>:3847/remote`; sleep after this episode or a set time. On Linux with niri, the remote can turn the screen off.
- **Desktop tray app and Linux CLI** — Electron tray on Linux, macOS, and Windows; on Linux, the `anime` command plus a systemd user service.
- **Hands-off playback** — resume after Stop, skip openings from the panel or remote, and keep the machine awake while TV mode is on.

## Quick start

You need [mpv](https://mpv.io/): Linux package manager, `brew install mpv` on macOS, or a build from [mpv.io/installation](https://mpv.io/installation/) on Windows. Stremio is only needed for addons. Only add stream addons and sources you're allowed to use.

**Desktop app.** Grab a build from [GitHub Releases](https://github.com/idkwherekevinis/nightscreen/releases) when one is published, or from the **Desktop build** workflow artifacts. To build on your machine:

```bash
npm install
npm run desktop:dist
```

The app sits in the tray with Start TV, Next, channels, and Stop. Closing the window keeps playback going; **Quit Nightscreen** in the tray stops everything. Builds are unsigned; install notes are in [docs/REFERENCE.md](docs/REFERENCE.md).

**From source** ([Node.js](https://nodejs.org/) >=20.9):

```bash
git clone https://github.com/idkwherekevinis/nightscreen.git
cd stremio-anime-tv
npm install
npm run dev
```

Open [http://localhost:3847](http://localhost:3847), follow it to [nightscreen.wherekevin.is](https://nightscreen.wherekevin.is) and click **Connect**. Approve in the small window that opens. Then check the shelf and press **Start TV mode**. To work on the UI without mpv or Stremio, run `NIGHTSCREEN_MOCK=1 npm run dev` (or turn on **Mock launches** in the panel) and open the local dashboard at `localhost:3847/local`.

On Linux, `scripts/anime` can keep the server warm as a systemd user service. Details are in the reference.

The desktop app stores the shelf in your user folder (`~/.config/Nightscreen/data` on Linux, `~/Library/Application Support/Nightscreen/data` on macOS, `%APPDATA%\Nightscreen\data` on Windows). From source it uses `data/` in the checkout.

**One-command setup.** One command installs what's missing, starts Stremio's streaming server, starts Nightscreen and prints where to open it. It never opens a browser tab by itself. Details: [docs/SETUP.md](docs/SETUP.md).

```bash
curl -fsSL https://nightscreen.wherekevin.is/setup.sh | bash
```

On Windows, in PowerShell: `irm https://nightscreen.wherekevin.is/setup.ps1 | iex`

## Checks

```bash
npm test
npm run lint
npm run typecheck
```

CI runs lint, typecheck, and a production build on Linux, and tests on Linux, macOS, and Windows.

Before you push, run the same three commands. Use `NIGHTSCREEN_MOCK=1` when you only need the panel.

## Repo map

| Path | What lives there |
| --- | --- |
| `src/app/` | Next.js panel, phone remote, and API routes |
| `src/components/` | Panel, shelf, channels, remote, and settings UI |
| `src/lib/` | Playback, shuffle, sources, platform helpers, store |
| `desktop/` | Electron tray app |
| `scripts/` | `anime` CLI, mpv wrapper, systemd unit |
| `data/` | Default shelf and local state |
| `docs/` | Brand assets and the full reference manual |

Full configuration, local-file naming, phone remote, systemd service, and troubleshooting: [docs/REFERENCE.md](docs/REFERENCE.md).

See also [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md), and [ROADMAP.md](ROADMAP.md).
