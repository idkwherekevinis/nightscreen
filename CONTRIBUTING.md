# Contributing to Nightscreen

Thanks for helping. Bug reports, fixes and small features are welcome. For anything bigger, open an issue first so we can agree on the shape. Check [ROADMAP.md](ROADMAP.md) for what's planned and what's out of scope.

## Setup

You need Node.js 20 or newer. mpv and Stremio are only needed to actually play something.

```bash
git clone https://github.com/idkwherekevinis/nightscreen.git
cd stremio-anime-tv
npm install
NIGHTSCREEN_MOCK=1 npm run dev
```

Open http://localhost:3847. With `NIGHTSCREEN_MOCK=1` (or **Mock launches** in the panel), Nightscreen logs each launch instead of opening mpv, so you can work on the panel, the remote and the picking logic on any machine, including a headless one.

To try the desktop app from a checkout: `npm run desktop:prepare && npm run desktop`.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Dev server on `0.0.0.0:3847` |
| `npm test` | Unit tests (vitest) |
| `npm run lint` | ESLint |
| `npm run typecheck` | Next route types, then `tsc --noEmit` |
| `npm run build` | Production build |
| `npm run build:hosted` | Static site for nightscreen.wherekevin.is, into `hosted/dist` |
| `npm run dev:hosted` | The same site at `localhost:3000`, talking to the Nightscreen on this computer |
| `npm run desktop:dist` | Desktop app for the system you're on |

Run `npm test`, `npm run lint` and `npm run typecheck` before you push. CI runs the tests on Linux, macOS and Windows.

## Tests

Tests live in `src/lib/__tests__/`, and in `src/hosted/__tests__/` for the hosted site. Route tests import the route handler and call it with a `Request`, mocking `@/lib/store` and anything that would reach the network or start a program. `policy-route.test.ts` and `unlock-route.test.ts` are good examples. Add a test for every bug you fix.

## Style

- TypeScript, no semicolons, double quotes. ESLint has the final word.
- Keep platform differences in `src/lib/platform.ts`.
- Routes that change state call `rejectCrossSite` first.
- New settings and env vars go in `.env.example` and the Configuration table in `docs/REFERENCE.md`.
- Words in the UI and docs: short sentences, plain English, no hype.
- Don't add stream addons to the built-in defaults, and don't change `data/default-shelf.json`.

## Pull requests

Keep them focused, describe how you tested, and mention which OS you tried it on. The template will ask.

## Security

Please don't open public issues for security problems. See [SECURITY.md](SECURITY.md).
