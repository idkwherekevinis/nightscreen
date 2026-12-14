# Nightscreen

Hands-off anime TV for a **Linux laptop + external monitor**, driven by **Stremio**.

You curate an allowlist of shows you already have in Stremio. Nightscreen picks what to play next, opens Stremio via deep link, keeps the laptop awake, and advances after each episode’s runtime — so you don’t have to babysit the remote.

## Local setup (`~/code`)

```bash
mkdir -p ~/code
cd ~/code
# if this repo isn’t already here:
# git clone <your-repo-url> nightscreen && cd nightscreen
cd ~/code/stremio-anime-tv   # or nightscreen — wherever you cloned

npm install
npm run dev
```

Open [http://localhost:3847](http://localhost:3847).

Optional symlink (matches this agent’s layout):

```bash
ln -sfn "$(pwd)" ~/code/stremio-anime-tv
```

### Laptop checklist

1. Install [Stremio](https://www.stremio.com/) and confirm `stremio` or `xdg-open stremio://…` works.
2. Optional but useful: `sudo apt install xdotool` so Nightscreen can press **Enter** to confirm the first stream.
3. Plug in the monitor, set Stremio to that display, fullscreen it.
4. In Nightscreen: search/add your anime, disable mock launches, hit **Start TV mode**.

## How it works

- **Shelf** — allowlist of series (Cinemeta / IMDb ids).
- **Start TV mode** — picks a show, builds `stremio:///detail/series/…`, launches Stremio.
- **Continue-then-hop** (default) — binge N episodes of one show, then jump to another.
- **Random episodes** — fully shuffle within the shelf.
- **Stay awake** — `systemd-inhibit` while TV mode is on.
- **Auto-advance** — uses Cinemeta runtime + a small buffer (override with Next / New show anytime).

State lives in `data/store.json` (gitignored). A new checkout copies `data/default-shelf.json` into that file, so the allowlist and playback policy are already set. Edit the default file and delete `data/store.json` to apply a new shelf.

## Scripts

| Command        | What it does                          |
| -------------- | ------------------------------------- |
| `npm run dev`  | Dev server on `0.0.0.0:3847`          |
| `npm run build`| Production build                      |
| `npm start`    | Production server on `0.0.0.0:3847`   |

### Mock mode (no Stremio)

```bash
NIGHTSCREEN_MOCK=1 npm run dev
```

Or toggle **Mock launches** in the Behavior panel. Useful for UI work and cloud agents.

## Notes

- Desktop Stremio deep links open the episode page; autoplay is best-effort (`autoPlay=true` + optional Enter via `xdotool`).
- Only use library / sources you’re allowed to stream.
- Designed as a long-running local Node process (`next dev` / `next start`), not serverless.
