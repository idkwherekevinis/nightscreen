# Setup

## Quick setup

One command installs what is missing, starts Stremio's streaming server with `NO_CORS=1`, starts Nightscreen at [http://localhost:3847](http://localhost:3847) and prints where to open it; it never opens a browser tab by itself. It takes no options, and running it again skips steps that are already done.

macOS or Linux:

```bash
curl -fsSL https://nightscreen.wherekevin.is/setup.sh | bash
```

Windows (PowerShell):

```powershell
irm https://nightscreen.wherekevin.is/setup.ps1 | iex
```

From a checkout: `bash scripts/setup.sh`, or on Windows `powershell -ExecutionPolicy Bypass -File scripts\setup.ps1`.

The first run prints a **pairing token** once. It is stored in `data/.setup-token`. The local page can read it from `GET /api/setup/token`. A page on nightscreen.wherekevin.is never uses it. You click **Connect** there and approve in the small window that opens, and the site gets its own token. With Wi-Fi access on, local callers of the setup routes also need the PIN, same as every other route, because their localhost check reads the Host header and a device on the network can fake it.

macOS needs [Homebrew](https://brew.sh). Linux uses the system package manager (and `sudo` when you aren't root). Windows uses winget, or Chocolatey if winget isn't there. Docker is used for the streaming server only when it is installed and running; otherwise the script downloads Stremio's standalone `server.js` and runs it with Node.

Tailscale and starting at login are not part of this command. They are actions on the local setup API below.

`NIGHTSCREEN_DRY_RUN=1` prints the steps without changing anything. It is for CI, not a user option.

## Setup API

All of these answer only when the request's host is `localhost`, `127.0.0.1` or `::1`.

Browser origins that get CORS headers, and Chrome's Private Network Access preflight (`Access-Control-Allow-Private-Network: true`):

- `https://nightscreen.wherekevin.is`
- `http://localhost:3000` and `http://127.0.0.1:3000` (development)

No other origin is allowed, and the response never uses `*`.

Local callers must send the setup token in `X-Nightscreen-Setup-Token` on every mutating call (`PUT` or `POST`).

The origins above are hosted callers. They send their own pairing token in that header, plus `X-Nightscreen-API-Version`, on every call, and the setup token is refused. `GET /api/setup/status` with neither header still answers without a token, and `POST /api/setup/update` accepts any API version so an old install can update. `GET /api/setup/commands` and `GET /api/setup/token` aren't open to them. See [local-api-contract.md](local-api-contract.md).

Errors are `{ "error": { "code": "...", "message": "..." } }`.

Types are in `src/lib/setup-contract.ts`.

| Method | Path | Body | Response |
| --- | --- | --- | --- |
| GET | `/api/setup/status` | | `{ os, stremio: { running, url, cors }, autostart: { enabled, supported }, tailscale: { installed, loggedIn, state, hostname?, url? } }` |
| GET | `/api/setup/commands` | | `{ macos, linux, windows }`, each `{ oneLiner, fromCheckout }` |
| GET | `/api/setup/token` | | `{ token }`, only for the local page (same origin, or no Origin) |
| PUT | `/api/setup/autostart` | `{ enabled }` | `{ autostart: { enabled, supported } }` |
| POST | `/api/setup/tailscale/install` | | `{ state, nextStep, authUrl? }` |
| POST | `/api/setup/stremio/start` | | `{ state, log }` |
| POST | `/api/setup/stremio/stop` | | `{ state, log }` |
| POST | `/api/setup/stremio/restart` | | `{ state, log }` |
| POST | `/api/setup/update` | | `{ state, log }` |

`os` is `macos`, `linux` or `windows`.

`tailscale.state` is `not_installed`, `installed`, `needs_privilege`, `needs_login`, `logged_in` or `error`.

`POST /api/setup/tailscale/install` returns `state` as `installed`, `needs_privilege`, `needs_login`, `logged_in` or `error`. `needs_privilege` means sudo or an administrator prompt is required, and `nextStep` is the command to run. `authUrl` is the Tailscale login link, when `tailscale up` prints one. The server never finishes the login.

Autostart uses a launchd agent on macOS (`~/Library/LaunchAgents/is.wherekevin.nightscreen.plist`), the existing systemd user unit on Linux, and a Task Scheduler logon task named `Nightscreen` on Windows.

`POST /api/setup/update` runs `git pull --ff-only`, `npm ci` and `npm run build`, then restarts the server.

Action `state` is `ok`, `running` or `error`. Poll `GET /api/setup/status` to see the result.
