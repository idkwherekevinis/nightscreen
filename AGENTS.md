<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

## Nightscreen project rules

Nightscreen is a long-running local Next.js server plus an Electron tray app. It spawns mpv, keeps timers and writes to its data folder, so treat it as a desktop program, not a serverless site.

- **Product purpose:** Nightscreen is strictly for ambient background noise, aesthetics, and vibes on a second screen — not an active watch tracker or airing-season planner. Keep UI and features low-friction and hands-off.
- `data/default-shelf.json` is the owner's shelf and stays the default for new installs. Don't replace or trim it.
- Don't add stream addons to the built-in defaults. Stream sources are the user's choice.
- Platform-specific code (Linux, macOS, Windows differences: finding programs, mpv IPC paths, keep-awake, launching) goes in `src/lib/platform.ts`, with tests in `src/lib/__tests__/platform.test.ts`.
- API routes that change state call `rejectCrossSite` from `src/lib/request-guard.ts` first. Route tests mock `@/lib/store` and other `src/lib` modules, as in `src/lib/__tests__/policy-route.test.ts`.
- New environment variables go in `.env.example` (one-line comment) and the Configuration table in `docs/REFERENCE.md`.
- Before committing, run `npm test`, `npm run lint` and `npm run typecheck`. Use `NIGHTSCREEN_MOCK=1` to work without mpv or Stremio.

Where the data folder (shelf, settings, `.internal-token`, `nightscreen.log`) lives:

| Run as | Data folder | Logs |
| --- | --- | --- |
| From source / `anime` command | `data/` in the checkout, or `NIGHTSCREEN_DATA_DIR` | `data/nightscreen.log`; without systemd also `~/.local/state/nightscreen/server.log` |
| Desktop app, Linux | `~/.config/Nightscreen/data` | `nightscreen.log` and `server.log` there |
| Desktop app, macOS | `~/Library/Application Support/Nightscreen/data` | same |
| Desktop app, Windows | `%APPDATA%\Nightscreen\data` | same |
