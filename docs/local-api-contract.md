# Local API contract for the hosted frontend

Status: proposed. Baseline: main at ef44115. Shared types: src/lib/local-api-contract.ts.
This is a contract only; nothing is deployed until Kevin says deploy.

The static site at https://nightscreen.wherekevin.is calls **http://localhost:3847**
on the same computer. No tunnel, website account, or Cloudflare proxy for local data.
Cloudflare serves only static files.

## 1. Answers to the connection-states questions

### 1.1 Can one click pair the hosted site?

**Today:** GET /api/setup/token returns the shared data/.setup-token only to the local
origin (or a caller with no Origin). rejectForeignTokenRead in src/lib/setup.ts rejects a
foreign Origin. The install guide already accepts a manually pasted token into
localStorage["nightscreen.setup-token"].

**Proposed:** yes. Clicking **Connect** sends
POST /api/pairing, described below. It mints a separate token for that browser profile and
origin, and never makes /api/setup/token readable cross-origin.

- Accept only the exact hosted origin and the two development origins in section 5.
- Require JSON and the X-Nightscreen-API-Version header, which force a CORS preflight.
- The frontend calls it only from the user's click on **Connect** or **Connect again**.
  Never call it automatically, including after revocation.
- If the server is bound beyond loopback, require the existing Wi-Fi PIN in this same call.

Tradeoff: this trusts the hosted site itself. A server cannot verify that a fetch came
from a user gesture; pressing Connect is enforced by the frontend. XSS or a compromised
Cloudflare deployment of nightscreen.wherekevin.is could therefore obtain a token. Any
process on the same computer could also forge Origin, but a process running as the same
user can already read the data folder. A LAN attacker would still need the PIN. This is
the simplest option matching Nami's one-click flow. A short code displayed on the local
screen would add an independent confirmation, but needs another screen and copying.
Keep that stronger flow as a fallback only if Kevin doesn't accept trusting the hosted
origin. Restrict the hosted page's scripts with CSP, and never load third-party scripts.

### 1.2 Does the Wi-Fi PIN apply to the hosted site on loopback?

**Today:** src/proxy.ts requires the ns_access cookie or the internal
X-Nightscreen-Token whenever NIGHTSCREEN_BIND_HOST is beyond loopback, including requests
to localhost. The cookie is HttpOnly and SameSite=Strict, so the hosted site can't use it.
The proxy uses Host checks, which a LAN device can forge.

**Proposed:**

| Server state | Pairing | Later hosted requests |
| --- | --- | --- |
| Loopback only | No PIN | Hosted pairing token |
| Wi-Fi access on (bound wide) | PIN required in POST /api/pairing | Valid hosted pairing token replaces the PIN cookie, only for the endpoints in this contract |

GET /api/version is public so the site can show the PIN field before connecting. A missing
PIN returns 401 pin_required; a wrong PIN returns 401 pin_invalid; neither deletes a
pairing token. PIN attempts use the existing reserveAttempt limiter in src/lib/access.ts:
five free failures, then a delay starting at 60 seconds and doubling up to one hour.

Tokens issued before Wi-Fi access was enabled remain valid afterwards; they were issued
to the same computer's browser. **Changing an existing PIN revokes all hosted pairings**,
matching the existing sign-out behavior for phone remotes. Setting the first PIN when
enabling Wi-Fi does not revoke them: they are re-bound to the new PIN by the PUT
/api/access handler. Store a fingerprint of the PIN credential with each pairing and check
it on every request.

Changing Wi-Fi access keeps its current rule: PUT /api/access is allowed only while the
server is bound to loopback, or by the Electron window with the internal token. A paired
hosted page on a server already bound wide gets canChange: false, as the local browser
does today.

### 1.3 How do users update?

See section 7. In short: use the in-app update when paired; otherwise pull, install,
build and restart in the default or custom checkout. Desktop users install a newer desktop
build. Rerunning the installer is not an update.

### 1.4 Will the local server keep serving the full dashboard?

**Today:** src/app/page.tsx, remote/page.tsx and unlock/page.tsx are served by the local
Next server, including inside Electron (desktop/main.cjs loads http://127.0.0.1:<port>).

**Proposed:** yes. Keep /, /remote and /unlock and their server-side reads. They remain
the browser fallback, the Electron UI, the Wi-Fi phone remote, and the checkout development
UI. Local same-origin requests keep their current URLs, authentication and responses.

### 1.5 How are pre-refactor installs detected?

**Today:** there is no /api/version. Only /api/setup/* returns CORS headers to the hosted
origin. GET /api/setup/status returns {os, stremio, autostart, tailscale}, unless Wi-Fi
access makes the proxy return a 401 without CORS.

**Proposed:** probe the fast GET /api/version first. If it doesn't give a readable
version, fall back to GET /api/setup/status, within the same discovery budget (section 3).
A recognizable setup-status response without API compatibility fields means **state 5,
needs update**. Nothing readable means state 2 or 8. Old installs with Wi-Fi access on are
the exception: their existing PIN response isn't readable cross-origin, so the hosted site
shows state 2. The user can open the local dashboard and update there. We can't change
responses from already installed versions.

### 1.6 Can the site tell whether an interrupted write was saved?

**Today:** no. Each mutation executes once per HTTP request. Reading /api/status shows
current data but can't prove whether a particular Next, pause toggle or seek happened.
Shelf data is written atomically to store.json (src/lib/store.ts).

**Proposed:** every hosted data or playback write sends a unique **Idempotency-Key**.
The server persists a receipt before executing and records the result afterwards.
GET /api/requests/:key reads that receipt (section 6). The frontend never automatically
resends an interrupted write.

## 2. Conventions

- Base URL: http://localhost:3847. Keep existing paths and success shapes; wrap existing
  handlers rather than duplicating routes under a versioned prefix.
- Encode path parameters with encodeURIComponent. GET query fields are URL parameters.
- Hosted fetch options: mode: "cors", credentials: "omit", cache: "no-store",
  redirect: "error". Use targetAddressSpace: "local" as PR #34 does.
- Send these headers on every hosted request except the initial discovery probes:
  - X-Nightscreen-API-Version: 1
  - X-Nightscreen-Setup-Token: <token>, reusing SETUP_TOKEN_HEADER from
    src/lib/setup-contract.ts. Never put tokens in URLs.
  - Content-Type: application/json for POST, PUT and PATCH, including {} for actions
    that take no input.
  - Idempotency-Key: a fresh UUID for every authenticated mutation except
    DELETE /api/pairing and pairing itself.
- Discovery may omit the token and API-version header.
- Success is 200 unless stated otherwise. All API responses use Cache-Control: no-store.
- Request bodies: keep the existing 64 KiB limit on routes using readJsonBody
  (channels, access, sources, TV, setup autostart). Shelf import keeps the UI's 2 MiB
  file limit; allow up to 2 MiB + 4 KiB for the JSON wrapper.
- All hosted responses add X-Nightscreen-API-Version: 1.

### Errors

Every error returned to the hosted frontend has this body, reusing the existing setup
error format:

    { "error": { "code": "not_found", "message": "Show not found" } }

| Status | Code | Meaning |
| --- | --- | --- |
| 400 | bad_request | Invalid JSON, field, action or missing/invalid idempotency key |
| 401 | pairing_required | No pairing token |
| 401 | pairing_invalid | Unknown token or token issued to another origin |
| 401 | pairing_revoked | Token was revoked, or the PIN changed |
| 401 | pin_required | Pairing needs the Wi-Fi PIN |
| 401 | pin_invalid | Wrong PIN during pairing |
| 403 | pin_not_set | Server is bound wide but has no PIN stored |
| 403 | origin_not_allowed | Origin isn't allowed |
| 403 | localhost_only | Host isn't localhost, 127.0.0.1 or ::1 |
| 403 | same_origin_only | Local-only endpoint called cross-origin |
| 403 | forbidden | Wi-Fi settings can only be changed in the local desktop window while bound wide |
| 404 | not_found | Unknown show, channel, Stremio action or API path |
| 405 | method_not_allowed | Unsupported method |
| 409 | conflict | Duplicate show/source, source limit, playback changed, or screen unavailable |
| 409 | idempotency_conflict | Idempotency key reused for a different request |
| 409 | request_in_progress | The same idempotent request is still running |
| 409 | request_cancelled | The client already resolved this key as not received |
| 413 | payload_too_large | Body exceeds the limit |
| 415 | unsupported_media_type | Write without JSON content type |
| 422 | unprocessable | Addon manifest check failed |
| 421 | host_not_allowed | Existing DNS-rebinding host check |
| 426 | api_incompatible | Client API version isn't supported; details contain VersionResponse |
| 429 | rate_limited | Pairing or PIN limit; Retry-After gives seconds |
| 500 | internal_error | Unexpected server error; don't expose exception details |
| 500 | setup_failed | Setup action failed; details contain {state, log} when available |
| 502 | upstream_failed | Catalog request or screen command failed |

Existing routes mostly return { "error": "message" }; setup routes already return the
nested object. A shared wrapper preserves successful bodies and converts errors for hosted
requests, keeping the status and message. For the two POST /api/sources 409 responses,
move the current sources payload into error.details. For failed Stremio actions, move
{state, log} into error.details. A Tailscale result with state "error" is currently a
200 response and stays that way.

A fetch rejection or timeout has no HTTP body: treat it as a connection problem, not as
revocation. Only pairing_invalid and pairing_revoked on a saved token show state 4.


## 3. Discovery and versions

### GET /api/version (new, unauthenticated)

Returns immediately without probing Stremio, scanning folders or creating files:

    {
      "app": "nightscreen",
      "version": "0.1.0",
      "apiVersion": 1,
      "minApiVersion": 1,
      "os": "linux",
      "install": "checkout",
      "pinRequired": false
    }

- version is the app package version, for display only.
- apiVersion is the newest API contract the local server supports; minApiVersion is the
  oldest. The site is built with one client API version, initially 1.
  - client < minApiVersion: site is too old, show Reload this page.
  - client > apiVersion: local app is too old, show Update Nightscreen.
  - otherwise compatible. Additive fields don't change the API version.
- install is "desktop" when Electron launches the server. Add an internal
  NIGHTSCREEN_DESKTOP=1 to the environment in desktop/main.cjs, and document it in
  .env.example and docs/REFERENCE.md. Existing NIGHTSCREEN_APP_ROOT and
  NIGHTSCREEN_DATA_DIR can also be set by source installs. Otherwise report "checkout".
- No folder paths, shelf data or tokens.

### Discovery within 2.5 seconds

1. Start GET /api/version.
2. If it returns app: "nightscreen" and numeric version fields, check compatibility.
3. If it fails, or has not answered after 1 second, start one GET /api/setup/status
   fallback with no custom headers. Old servers don't add CORS headers to unknown routes,
   so their 404 usually appears to the browser as a failed fetch. Keep the original
   version request running if it is still pending.
4. If /api/version succeeds, use it. Otherwise, a legacy setup-status JSON object with
   os in macos/linux/windows and object fields stremio, autostart and tailscale means
   an older Nightscreen: show state 5 with "Installed: older version".
5. If both finish without identifying Nightscreen, or 2.5 seconds elapse, abort and show
   state 2, or state 8 when the browser reports a block. Ignore late results.

Transition: until the hosted frontend replaces the currently deployed PR #34 landing
page, that landing page still reads GET /api/setup/status without a token. Preserve that
one legacy read, including its existing PIN check, only when neither
X-Nightscreen-Setup-Token nor X-Nightscreen-API-Version is present. Remove it after the
hosted frontend is deployed.

### Mid-session compatibility

Recheck /api/version after reconnecting. Every other authenticated hosted request carries
X-Nightscreen-API-Version; reject an unsupported value with 426 api_incompatible before
doing any work. Exceptions: GET /api/version, and POST and GET /api/setup/update, so a
paired user can still update. A hosted request to a protected endpoint without the version
header is treated as incompatible (426).

## 4. Pairing and authentication

### POST /api/pairing (new)

Body: {}, { "pin": "1234" }, { "token": "<existing setup token>" }, or both
token and pin.

1. Check Host and exact Origin. This endpoint rejects missing or disallowed origins.
2. Apply a global limit of 10 pairing requests per 60 seconds; above it return 429
   rate_limited with Retry-After: 60.
3. If bound wide, verify pin using pinMatches and the existing PIN limiter. Don't set a
   cookie.
4. If token is present, compare it in constant time with data/.setup-token. A wrong manual
   token returns 401 pairing_invalid.
5. Generate 32 random bytes. Store only their SHA-256 hash, the origin, creation time and
   PIN fingerprint in data/.hosted-pairings.json, mode 0600, written atomically.
6. Return 200 { "token": "<64 hex characters>", "expiresAt": null }.

Tokens don't expire on a timer; they last until revoked. Store the token in
localStorage under nightscreen.hosted-pairing-token, otherwise keep it in memory for
that tab. Sync tabs with the storage event. Never send either token to Cloudflare.

A hosted token is accepted only from the origin it was issued to. Read the pairing file
on each request so revocation and the separate proxy/route bundles see the same state.
The internal .internal-token is never accepted as a substitute for a hosted pairing token
on browser requests and is never returned to the website.

### DELETE /api/pairing (new)

- Hosted caller with a valid token: revoke that browser's token.
- Local same-origin dashboard, subject to the existing PIN check: revoke all hosted
  pairings and atomically replace data/.setup-token, invalidating manually copied tokens.
  Expose this as a "Disconnect hosted browsers" control in the local Settings.
- Return 200 { "revoked": <number> }.
- Keep revoked token hashes for 30 days so the next request returns pairing_revoked.
  After that, or for an unknown token, return pairing_invalid. Both lead to state 4.
- A PIN change revokes hosted tokens the same way.

### GET /api/setup/token (local only)

Remains 403 same_origin_only for any cross-origin caller. Also reject requests whose
Sec-Fetch-Site is cross-site or same-site, even without Origin. Don't attach
cross-origin CORS headers to this route. Its same-origin local behavior stays unchanged.


## 5. CORS and Private Network Access

Exact cross-origin allowlist:

- https://nightscreen.wherekevin.is (HOSTED_ORIGIN in src/lib/setup.ts)
- http://localhost:3000 (development frontend)
- http://127.0.0.1:3000 (development frontend)

No wildcards, suffixes, preview deployments, null origins or other ports. The current
setup CORS code allows every port on http://localhost and http://127.0.0.1; the new
contract narrows this to the list above. Same-origin local UI, including Electron on
another port, is unaffected. A development frontend served from one of these origins
still has to pair.

Today rejectCrossSite in src/lib/request-guard.ts rejects every cross-site mutation.
Extend it only for the allowlisted origins after verifying the hosted token. Apply CORS
and authentication to every endpoint below, not just /api/setup/*.

On every response to an allowed origin, including errors from the proxy:

    Access-Control-Allow-Origin: <exact request Origin>
    Vary: Origin
    Access-Control-Expose-Headers: Content-Disposition, Retry-After, X-Nightscreen-API-Version, Idempotency-Replayed

Return Access-Control-Allow-Private-Network: true when the request has
Access-Control-Request-Private-Network: true. Don't send
Access-Control-Allow-Credentials; the hosted client doesn't use cookies.

### Preflight

Handle OPTIONS in src/proxy.ts before the PIN and pairing checks, because preflights
carry no credentials. Still check Host first.

- Allowed origin, documented path, and allowed method and headers: return **204** with
  the CORS headers above plus:
  - Access-Control-Allow-Methods: GET, POST, PUT, PATCH, DELETE, OPTIONS
  - Access-Control-Allow-Headers: Content-Type, X-Nightscreen-Setup-Token, X-Nightscreen-API-Version, Idempotency-Key
  - Access-Control-Max-Age: 600
- Disallowed origin or null: **403** origin_not_allowed, without CORS headers.
- Unsupported method or header: **403** forbidden, with CORS headers for an allowed origin.
- Unknown API path: **404** not_found, with CORS headers for an allowed origin.
- Preflight on /api/setup/token from a foreign origin: **403** same_origin_only.

Actual requests: check Host, then origin. If the origin is an allowed cross-origin one,
require the hosted token and API version before invoking the handler. Don't fall back to
the PIN cookie or internal token for cross-origin requests. Public exceptions are
GET /api/version, POST /api/pairing, and the transitional setup-status read in section 3.
Reject any other cross-origin request to /api/* with 403. If Origin is absent but
Sec-Fetch-Site is cross-site or same-site, reject the API request as well.

## 6. Interrupted writes

Required for every hosted POST, PUT, PATCH and DELETE under the shelf, settings, playback,
source, access and setup endpoints below. Not used for POST or DELETE /api/pairing, so
tokens are never stored in receipts.

1. The client generates an Idempotency-Key (UUID) per user action and keeps it in memory;
   sessionStorage may hold the unresolved key and action name, but no PIN or token.
2. Before executing, the server atomically writes a pending receipt to
   data/.hosted-requests/, mode 0700. The receipt is scoped to the calling pairing and
   contains a keyed hash of method, path and body; don't store raw request bodies, which
   can contain PINs or addon keys.
3. Execute the existing handler, then store the resulting status and redacted response.
   Return the original result.
4. A duplicate key with the same fingerprint returns the stored result and
   Idempotency-Replayed: true without executing again. If still pending, return 409
   request_in_progress. A different fingerprint returns 409 idempotency_conflict.

### GET /api/requests/:key (new, authenticated)

Returns 200 with one of:

| Response | Meaning |
| --- | --- |
| { "state": "completed", "status": 200, "body": ... } | Finished; status and body are the original success or error. This also covers failures. |
| { "state": "pending" } | Still running. Check again shortly. |
| { "state": "not_received" } | The server hasn't received this key. It records a tombstone, so if the original request arrives later it is rejected with 409 request_cancelled. |
| { "state": "unknown" } | The server stopped during execution, or completion couldn't be recorded. The outcome can't be proven. |

The lookup, reservation and tombstone must be serialized with each other. A key belonging
to another pairing is treated as absent for the caller; receipts are scoped per pairing.
Keep receipts for 24 hours, across restarts. On startup, change leftover pending receipts
to unknown. Delete expired receipts; clients treat an unresolved write older than 24 hours
as unknown. If the initial receipt can't be written, don't execute the action and return
500 internal_error.

After reconnecting, check the version, read each unresolved receipt, then reload
GET /api/status and any open panel data. If a receipt is unknown, show the fresh data and
Nami's message asking the user to check before trying again. Read-back alone can't prove
whether a relative playback action ran.


## 7. Updating

Today POST /api/setup/update runs git pull --ff-only, npm ci and npm run build, then
restarts the server. It is synchronous and only works in a Git checkout.
scripts/setup.sh and scripts/setup.ps1 skip an existing checkout and leave an already
running server alone.

### Manual updates (work for current and old installs)

Default checkout, macOS and Linux:

    cd "$HOME/code/personal/stremio-anime-tv" && git pull --ff-only && npm ci && npm run build

Default checkout, Windows PowerShell:

    cd "$HOME\code\personal\stremio-anime-tv"; if ($?) { git pull --ff-only; if ($LASTEXITCODE -eq 0) { npm ci; if ($LASTEXITCODE -eq 0) { npm run build } } }

Custom folder: run the same commands from that checkout. The installers use
NIGHTSCREEN_DIR or the current checkout. Older Linux service installs may be in
~/code/stremio-anime-tv. A paired browser gets installDir from GET /api/status and
substitutes it, quoting it for the shell. Before pairing, show the default command and
explain that the first path can be replaced.

Then restart, because rerunning the build doesn't replace the running process:

- Linux with systemd: systemctl --user restart nightscreen.service. Prefer this to
  anime --off, which also disables the service.
- macOS with launchd autostart:
  launchctl kickstart -k gui/$(id -u)/is.wherekevin.nightscreen
- Otherwise stop the running Nightscreen server (Ctrl+C in its terminal, or stop the
  background server), then run npm run start in the same folder. Preserve custom PORT
  and NIGHTSCREEN_DATA_DIR settings.

Desktop (Electron): quit Nightscreen from the tray, install the newer desktop build over
the existing app, and reopen it. Use GitHub Releases when a release exists; currently
.github/workflows/desktop.yml only stores workflow artifacts for two weeks, or the app
can be built with npm run desktop:dist. Desktop data is in the user's application-data
folder and survives reinstalling. There is no desktop auto-updater today. Don't show git
commands for a desktop install.

### In-app update

- POST /api/setup/update with {}: existing local callers keep the current synchronous
  behavior. For a paired hosted caller, return **202** with UpdateStatus and run the same
  steps in the background.
- GET /api/setup/update (new, authenticated): return the persisted UpdateStatus.
  Persist it in data/.update-status.json so progress and errors survive the restart.
  States: idle, running, restarting, error. Steps: pull, install, build, restart.
  On startup after a successful update, reset restarting to idle. If the server starts
  and finds an interrupted running update that didn't reach restarting, mark it error.
- If an update is already running, another POST returns **409** conflict.
- Desktop: return **409** conflict with a message to install a newer desktop build.
- Keep the legacy local response shapes.

For a pre-refactor server, the new hosted pairing doesn't exist. Show manual commands.
If that browser already has a token saved by the existing install guide under
nightscreen.setup-token, it may use that token for the old synchronous
POST /api/setup/update, unless the old server's PIN lock prevents it. Parse both the old
{state, log} and new error bodies. Otherwise don't show the update button for an old

Poll during updates with the discovery schedule. While waiting, lost connections are
expected during restart.

A later simplification can add an opt-in update mode to the downloaded installers, but
it isn't required for this contract.

## 8. Inventory of current server-side UI dependencies

| Current code | What it does | Hosted replacement |
| --- | --- | --- |
| src/app/page.tsx | Dynamic server component; readStore(), clientStore(), lanAddresses(), PORT | GET /api/status, with remoteUrls |
| src/app/remote/page.tsx | Dynamic server component; clientStore(await readStore()) | GET /api/status |
| src/app/unlock/page.tsx | Reads next and sanitizes it with safeNextPath | No hosted unlock page; PIN is part of pairing |
| src/app/layout.tsx, src/app/manifest.ts | Static metadata, theme bootstrap; manifest for /remote | Export as static files; keep theme behavior |
| src/components/poster-art.tsx | next/image with unoptimized; loads posters directly | Same direct image URLs |
| src/lib/store.ts, client-store.ts, shuffle.ts, sources.ts | JSON data, defaults, redaction, environment addon URLs | Existing handlers behind the wrapper |
| src/lib/orchestrator.ts, player.ts, mpv-ipc.ts, screen.ts | mpv processes and IPC, timers, screen power | /api/tv, /api/player, /api/screen |
| src/lib/cinemeta.ts, discover.ts, anilist.ts, local-library.ts | Catalog requests and local folder scans | /api/search, /api/discover, /api/shows, /api/sources |
| src/lib/setup.ts, access.ts, src/proxy.ts | Setup processes, pairing token, PIN and host checks | Setup endpoints and sections 4–5 |
| src/instrumentation.ts | Creates internal token and starts the orchestrator | Remains local |

There are no server actions ("use server"). All src/components UI is client-side except
the presentational rich-text.tsx. The dashboard, remote and setup panels send relative or
loopback fetch requests. Channels, show-settings, labels, locked and theme modules used by
the UI don't read server files.

No UI endpoint uses SSE, WebSockets or sendBeacon. Keep the existing polling:

- Dashboard: /api/status every 4 seconds; two consecutive failures mean disconnected.
- Remote: /api/status, /api/player (while running) and /api/screen every 2 seconds.
- Player bar: /api/player every 2 seconds during non-mock playback.
- Install guide: /api/setup/status every 5 seconds while open.
- Sources: /api/sources every 2.5 seconds while a folder is scanning, up to 10 times.
- Search: /api/search after a 280 ms debounce, for at least 2 characters.
- usePoll pauses while the document is hidden and refreshes when it becomes visible.


## 9. Endpoints

Every endpoint in this section requires the hosted pairing token. "Existing" means the
wrapper calls the current src/app/api/<path>/route.ts handler. Common errors from
section 2 apply throughout; the table lists endpoint-specific errors. All successful
calls return 200 unless noted.

ClientStore is AppStore without history, with addon URLs redacted. Never return the raw
store: addon URLs can contain debrid keys.

### Status, discovery and catalog

| Method and path | Request | Response | Specific errors |
| --- | --- | --- | --- |
| GET /api/status | none | HostedStatus: ClientStore plus remoteUrls and installDir | — |
| GET /api/health | none | HealthReport: {checkedAt, ok, checks[]} | — |
| GET /api/search | ?q= | {results: CinemetaSearchHit[]}; fewer than 2 characters returns [] | 502 |
| GET /api/discover | ?type=all\|anime\|series\|movie, ?sort=popular\|year, ?genre=, ?limit= | {results: DiscoverHit[]} | 502 |

GET /api/status also resumes playback if the screen woke up, as it does today.
remoteUrls are http://<LAN address>:<port>/remote, matching the current dashboard;
installDir is null for desktop. Legacy /api/status stays unchanged.
Discovery defaults: type all, sort popular, limit 40 (clamped to 10–60); genre is trimmed
to 40 characters.

### Shelf and channels

| Method and path | Request | Response | Specific errors |
| --- | --- | --- | --- |
| GET /api/shows | none | {shows} | — |
| POST /api/shows | {imdbId} | {show, shows} | 400 invalid id, catalog failure or duplicate |
| PATCH /api/shows/:id | any of enabled, weight, seasons, fromSeason, toSeason, order, bingeCount, excludedEpisodes | {shows} | 400 invalid settings; 404 unknown show |
| DELETE /api/shows/:id | none | {shows} | 404 unknown show |
| GET /api/shelf | none | ShelfFile download: {format: "nightscreen-shelf", version: 1, exportedAt, shows, channels?} | — |
| POST /api/shelf | {shelf, mode?: "merge" \| "replace"} | {shows, channels, added, channelsAdded, skipped, mode} | 400 invalid file or no usable shows; 413 |
| GET /api/channels | none | {channels, activeChannelId}; null means Everything | — |
| POST /api/channels | {name, showIds?, bingeCount?, order?, skipSpecials?} | ClientStore & {channel} | 400 invalid or duplicate channel, or limit of 20 |
| PATCH /api/channels/:id | any channel fields; null clears an override | ClientStore & {channel} | 400 invalid; 404 unknown channel |
| DELETE /api/channels/:id | none | ClientStore | 404 unknown channel |

Show ids may be the show id or IMDb id. enabled ignores non-boolean values as today;
weight of at least 1 is rounded and capped at 10. Show setting null clears seasons or
overrides. The hosted shelf export can't use the current plain <a href="/api/shelf">
link, because that link can't send the token: fetch the file with authentication and
download a Blob, using the exposed Content-Disposition filename
nightscreen-shelf-YYYY-MM-DD.json.

### Settings and sources

| Method and path | Request | Response | Specific errors |
| --- | --- | --- | --- |
| GET /api/policy | none | {policy: PlaybackPolicy} | — |
| PUT /api/policy | Partial<PlaybackPolicy> | {policy} | 400 non-object body |
| GET /api/sources | none | SourcesResponse | — |
| POST /api/sources | {url}, {kind: "folder", path}, or {rescan: true} | SourcesResponse | 400 invalid URL or folder; 409 duplicate or limit of 20; 422 addon check failed |
| PUT /api/sources | {sources: SourceRow[]} | SourcesResponse | 400 invalid list or unreadable new folder |
| DELETE /api/sources | none | SourcesResponse | — |

Policy updates keep existing filtering: unknown fields and wrong types are ignored;
bingeCount is clamped to 1–12 and advanceBufferMinutes to 0–30. The server still applies
stay-awake and Discord changes.

SourcesResponse: {sources, usingDefaults, fromEnv, folders}. Send saved source rows back
by id when reordering or toggling; the server resolves redacted addon URLs. DELETE resets
addons to the built-in list and keeps folders.

### Playback and screen

| Method and path | Request | Response | Specific errors |
| --- | --- | --- | --- |
| POST /api/tv | TvRequest, below | ClientStore | 400 invalid action or value; 404 unknown channel; 409 playback changed |
| GET /api/player | none | {playback: PlaybackState \| null} | — |
| POST /api/player | PlayerRequest, below | {playback} | 400 unknown action; 409 nothing playing |
| GET /api/screen | none | {available, on, pausedByScreenOff} | — |
| POST /api/screen | {action: "off"} or {action: "on"} | ScreenStatus | 400 unknown action; 409 unavailable; 502 screen didn't respond |

TV requests:

- {action: "start" | "stop" | "next" | "skip-show" | "replay"}
- {action: "skip" | "never" | "drop-show", episodeId?, launchId?}. Send the episode and
  launch ids currently displayed so a stale click can't affect another episode.
- {action: "sleep", value: number | "episode" | null}; minutes are rounded and must be
  1–720; null turns the timer off.
- {action: "channel", channelId: string | null, now?: boolean}.

The internal TV actions ended, closed and failed come from mpv and scripts. Reject them
from hosted clients with 400 bad_request; keep them working for local processes.

Player requests: {action: "pause"} toggles pause; {action: "seek", value?} moves by
relative seconds; {action: "volume", value?} changes volume by a delta;
{action: "skip"} skips the current opening, ending or recap. Preserve current defaults:
a missing or zero seek value means 10 seconds, a missing or zero volume value means 5;
seek is clamped to ±600 and volume delta to ±50.
PlaybackState: {paused, position, duration, volume}.

### Wi-Fi access and setup

| Method and path | Request | Response | Specific errors |
| --- | --- | --- | --- |
| GET /api/access | none | {lan, pinSet, canChange, addresses} | — |
| PUT /api/access | {lan?, pin?} | same AccessResponse | 400 invalid PIN or LAN without PIN; 403 bound wide |
| POST /api/unlock | {pin} | local only: {ok: true} and PIN cookie | Not exposed cross-origin; hosted pairing handles the PIN |
| GET /api/setup/status | none | SetupStatus | 500 setup_failed; transitional unauthenticated read in section 3 |
| GET /api/setup/commands | none | SetupCommands | Bundle these commands into the static site for offline use |
| GET /api/setup/token | none | local only: {token} | 403 same_origin_only cross-origin |
| PUT /api/setup/autostart | {enabled: boolean} | {autostart: {enabled, supported}} | 400; 500 setup_failed |
| POST /api/setup/stremio/:action | {} ; action is start, restart or stop | {state, log} | 404 unknown action; 500 setup_failed with details |
| POST /api/setup/tailscale/install | {} | {state, nextStep, authUrl?} | 500 setup_failed |
| POST /api/setup/update | {} | 202 UpdateStatus for hosted caller | 409 already running or desktop; later failure through GET |
| GET /api/setup/update | none | UpdateStatus | — |

PINs are 4–64 characters. Changing Wi-Fi access restarts the local server on the new
bind address; expect a short disconnect. Setup shape details remain in
src/lib/setup-contract.ts.

## 10. Endpoints for each connection state

| State | Endpoints and behavior |
| --- | --- |
| 1. Looking for Nightscreen | GET /api/version, fallback GET /api/setup/status for old installs; then GET /api/status to verify the saved token and load the dashboard. |
| 2. Not running or not installed | No server response. Show bundled SETUP_COMMANDS. Repeat discovery on Nami's schedule. |
| 3. First-time pairing | GET /api/version gives pinRequired. POST /api/pairing with {} or {pin}, or {token, pin?} for manual pairing. Then GET /api/status. |
| 4. Pairing revoked or invalid | Any protected endpoint returning 401 pairing_revoked or pairing_invalid. Re-pair only after a click with POST /api/pairing. DELETE /api/pairing performs revocation. |
| 5. Version mismatch | GET /api/version or legacy GET /api/setup/status; mid-session 426. Authenticated GET /api/status provides installDir. POST and GET /api/setup/update for in-app updates. |
| 6. Phone or tablet | No requests. The local /remote and its existing LAN API continue to serve phones over Wi-Fi. |
| 7. Connection lost | Repeat discovery, GET /api/requests/:key for unresolved writes, GET /api/status, then refresh open panels (player, screen, sources, health or setup). |
| 8. Browser blocked | Same endpoints and headers as every other request, with CORS on preflights and errors. The browser, not the API, reports permission, CSP and mixed-content blocks. Fallback link opens the local dashboard. |

## 11. Keeping the local UI and hosting the static site

**Local UI:** retain the existing Next server, pages and route handlers. Requests from the
same origin, Electron, curl, anime, and mpv keep the existing PIN cookie/internal-token
behavior, response bodies and error formats. Distinguish a hosted request by an Origin
header that is present and differs from the local server's own origin. A request with
Origin: null is never treated as local. Don't trust X-Forwarded-Host.
Implement the hosted behavior as one wrapper around existing handlers, with preflight
handling in src/proxy.ts. Change the cross-site guard only for verified hosted requests.
The shared UI components can use one small fetch adapter: relative URLs on the local
origin, the hosted base URL and headers on the static site.

**Desktop:** Electron continues to load its local server and inject the internal token.
It may choose a port from 3847 to 3866 if 3847 is busy. The hosted site only contacts
3847; if Electron moved to another port, use the desktop window or free port 3847.

**Static hosting:** build a separate static frontend for the #34 Cloudflare Worker in
hosted/. Serve / and /remote; the hosted /remote page uses the same pairing flow.
Next.js static export doesn't support the existing server pages, API routes and
src/proxy.ts, so don't switch the local build itself to output: "export". Exclude the
local-only unlock page from the hosted build or make its query handling client-side.
Serve assets, the manifest and icons from Cloudflare. Keep frame denial headers and add
a CSP allowing connections to http://localhost:3847. Don't deploy until Kevin says deploy.

## 12. Risks and open questions

- **Chromium:** Chrome 142 and later ask for Local Network Access permission. Sending
  Access-Control-Allow-Private-Network supports older Private Network Access preflights
  but doesn't replace the user's permission. Verify on peak in the browsers Kevin uses.
- **Safari and Firefox:** HTTPS-to-localhost HTTP behavior differs by browser and version.
  Safari has had WebKit issues with localhost content from HTTPS pages. A browser failure
  can't be fixed by more CORS headers; the local dashboard remains the fallback.
  Safari also blocks third-party cookies, another reason to use a header rather than cookies.
- **Port and address:** the server defaults to 127.0.0.1. localhost can resolve to IPv6
  ::1 first in some browsers. Verify localhost connectivity; the hosted CSP need only add
  http://127.0.0.1:3847 if testing shows a fallback is necessary. Don't automatically send
  tokens to other ports.
- **Security decision:** one-click pairing trusts all JavaScript served by the hosted
  origin. The alternative is a code shown on the local Nightscreen screen.
- **Old installs with Wi-Fi on:** their PIN-protected discovery is unreadable cross-origin,
  so they appear offline until updated locally.
- **Theme:** ns-theme is stored per origin. The hosted site starts with the system theme
  unless the user chooses a theme there.
- **Open PRs:** #32 changes the dashboard layout and #33 changes repository URLs; neither
  changes the API routes inventoried here. Rebuild the hosted frontend from main after
  both merge.

