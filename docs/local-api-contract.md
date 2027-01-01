# Local API contract for the hosted frontend

Status: proposed. Baseline: main at ef44115. Shared types: src/lib/local-api-contract.ts.
This is a contract only; nothing is deployed until Kevin says deploy.

**Implemented so far.** A paired hosted browser may call exactly these (HOSTED_ENDPOINTS in
src/lib/hosted-api.ts):

- GET /api/version, POST /api/pairing/start and POST /api/pairing/confirm (no token)
- DELETE /api/pairing, GET /api/requests/:key
- GET /api/status, /api/health, /api/search and /api/discover
- POST /api/shows; PATCH and DELETE /api/shows/:id
- GET and POST /api/shelf
- POST /api/channels; PATCH and DELETE /api/channels/:id
- GET and PUT /api/policy; GET, POST, PUT and DELETE /api/sources; GET and PUT /api/access
- POST /api/tv; GET and POST /api/player; GET and POST /api/screen
- GET and PUT /api/displays
- GET /api/setup/status; PUT /api/setup/autostart; POST /api/setup/stremio/:action,
  /api/setup/tailscale/install and /api/setup/update

GET and DELETE /api/pairing/pending are implemented for the local dashboard only.

Not implemented:

- The write receipts in section 6. GET /api/requests/:key always answers unknown.
- GET /api/setup/update and the 202 background update. POST /api/setup/update is
  synchronous for hosted callers too.
- Converting old string errors to coded errors. The site reads both.

The static site at https://nightscreen.wherekevin.is calls **http://localhost:3847**
on the same computer. No tunnel, website account, or Cloudflare proxy for local data.
Cloudflare serves only static files.

## 1. Answers to the connection-states questions

### 1.1 Can one click pair the hosted site?

**Today:** GET /api/setup/token returns the shared data/.setup-token only to the local
origin (or a caller with no Origin). rejectForeignTokenRead in src/lib/setup.ts rejects a
foreign Origin.

**Decided:** no. Kevin chose code-based pairing. Clicking **Connect** calls
POST /api/pairing/start, which returns only a pairing id and displays a six-character code
on the computer itself. The user types or pastes that code on the hosted site, and
POST /api/pairing/confirm exchanges it for a revocable token for that browser (section 4).
This replaces the one-click and manual-token flows in Nami's earlier states spec.

The hosted site never receives the code through the API. XSS or a compromised hosted
deployment still can't obtain a token unless the user reads and enters a code from the
local screen. Keep the hosted page's CSP and don't load third-party scripts.

### 1.2 Does the Wi-Fi PIN apply to the hosted site on loopback?

**Today:** src/proxy.ts requires the ns_access cookie or the internal
X-Nightscreen-Token whenever NIGHTSCREEN_BIND_HOST is beyond loopback, including requests
to localhost. The cookie is HttpOnly and SameSite=Strict, so the hosted site can't use it.
The proxy uses Host checks, which a LAN device can forge.

**Proposed:** the hosted site doesn't ask for the Wi-Fi PIN, whether or not Wi-Fi access
is on. Entering the code shown on the local screen proves that the user can see that
screen.

| Server state | Pairing | Later hosted requests |
| --- | --- | --- |
| Loopback only | Code shown locally | Hosted pairing token |
| Wi-Fi access on (bound wide) | Code shown locally; no PIN | Valid hosted pairing token, only for the endpoints in this contract |

The proxy exempts a request from the PIN check only when its method and path are a hosted
endpoint, its Origin is an allowed hosted origin and its Host is loopback. The one hosted
endpoint it doesn't exempt is the tokenless setup-status read in section 3. Only GET
/api/version, POST /api/pairing/start and POST /api/pairing/confirm work without a token,
and they don't grant access to data. Every other hosted API call needs a valid hosted
pairing token. A LAN device that forges localhost and an allowed
Origin can at most start a rate-limited pairing and display a code; it can't read the
code or get a token without it.

The local dashboard, its code overlay and the Wi-Fi phone remote keep the existing PIN
check. Hosted pairings are independent of the Wi-Fi PIN: changing the PIN signs out phone
remotes as today, while hosted browsers lose access through DELETE /api/pairing.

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

A rate-limited error also includes `retryAfterSeconds` inside the `error` object.

| Status | Code | Meaning |
| --- | --- | --- |
| 400 | code_mismatch | Pairing confirm: wrong code |
| 400 | bad_request | Invalid JSON, field, action or missing/invalid idempotency key |
| 401 | pairing_required | No pairing token |
| 401 | pairing_invalid | Unknown token or token issued to another origin |
| 401 | pairing_revoked | Token was revoked |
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
| 410 | code_expired | Pairing confirm: code expired, replaced, cancelled or already used |
| 413 | payload_too_large | Body exceeds the limit |
| 415 | unsupported_media_type | Write without JSON content type |
| 422 | unprocessable | Addon manifest check failed |
| 421 | host_not_allowed | Existing DNS-rebinding host check |
| 426 | api_incompatible | Client API version isn't supported; details contain VersionResponse |
| 429 | rate_limited | Pairing limit; error.retryAfterSeconds plus Retry-After header |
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
      "install": "checkout"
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

The server keeps one pairing attempt at a time, in memory shared through globalThis so
all route bundles see it. Pending codes aren't written to disk or logs; a server restart
clears them. Increment an opaque string version on every change, including expiry.
Include a random per-process prefix so a restart also changes the version.

### POST /api/pairing/start (new, no token)

Body: {} or **{ "match": "<6 chars>" }**. Requires JSON, X-Nightscreen-API-Version, a loopback Host and an exact allowed
origin from section 5. Missing or disallowed origins return 403.

1. Apply a global limit of 5 starts per 10 minutes. Above it, return 429 and leave the
   current attempt unchanged.
2. Generate a random 24-byte pairing id and a six-character code using crypto.randomInt.
   Alphabet: **23456789ABCDEFGHJKMNPQRSTUVWXYZ**. It excludes 0, O, 1, I and L.
3. Atomically replace any previous attempt, including a pending code. Bind the new attempt
   to the request's Origin. It expires 120 seconds after creation.
4. Update the local overlay.
5. Return 200 **{ "id": "<random id>", "expiresAt": "<ISO time>" }**. Never return the
   pairing code or a token from this endpoint.

match is optional: six characters from the same alphabet, picked by the hosted site and
shown there. GET /api/pairing/pending returns it so the local approve card can show the
same characters. It is only a visual check, never the secret code; anything else is 400.
Pairing does not show the secret code, or the match code, on the TV.

The frontend calls start only when the user clicks **Connect**, **Connect again** or
**Get a new code**. Never start automatically, including after revocation or expiry.

### Approve

This is the primary flow. The hosted site picks a match, shows it, and calls start with
**{ "match" }**. The local approve card shows the same match. The user clicks Approve
on this computer. The hosted site then confirms with **{ "id" }**.

**POST /api/pairing/confirm** with body **{ "id" }** and no code waits up to 25 seconds
for that click. Same Host, Origin, JSON and API-version requirements as start. The Origin
must also match the origin that started this attempt. It returns 200 with the token
(state becomes paired), **202 { "state": "waiting" }** to call again, or 410 code_expired
when the attempt expired, was replaced or cancelled, or came from another origin. These
calls don't count toward the confirmation limit, since there is nothing to guess.

**POST /api/pairing/approve** is local only: loopback Host and the same-origin check used
by GET /api/pairing/pending, no CORS, never in the hosted endpoint list. Body
**{ "version" }** from the latest pending poll, so a stale card can't approve a newer
request. It returns 200 **{ "approved": true }**, or 410 code_expired when nothing is
pending or the version moved. "Not me" is DELETE /api/pairing/pending.

### Typed code (fallback)

POST /api/pairing/confirm with **{ "id": "<pairing id>", "code": "<entered code>" }**
is still supported. Same Host, Origin, JSON and API-version requirements as start. The
Origin must also match the origin that started this attempt.

- Normalize the code on both sides by removing whitespace and hyphens and converting to
  uppercase, so "abc-234", "ABC 234" and a pasted "abc234" are equivalent. Reject a
  malformed body with 400 bad_request. A well-formed string of the wrong length or with
  other characters counts as a wrong code.
- Compare codes in constant time.
- Wrong code: **400 { "error": { "code": "code_mismatch", "message": "That code didn't match." } }**. After 5 failed attempts, invalidate
  the code and set the local state to cancelled. The fifth failure returns the 429 body below with retryAfterSeconds: 60. Later confirmations of that id return 410.
- Rate limit: also allow at most 10 confirmation attempts per 10 minutes across all
  pairing attempts. Every well-formed attempt counts, successful, failed or answered with
  410. This prevents repeated starts from giving unlimited guesses. While limited, return
  **429 { "error": { "code": "rate_limited", "message": "Too many attempts.", "retryAfterSeconds": <seconds> } }** and a Retry-After
  header, without checking the code.
- Expired, replaced, cancelled, invalidated, already used, unknown, or from another
  origin: **410 { "error": { "code": "code_expired", "message": "This pairing code is no longer valid." } }**.
- On a match, consume the code atomically before returning, so only one of two concurrent
  confirmations can succeed. Generate a 32-byte token and store only its SHA-256 hash,
  the origin and creation time in data/.hosted-pairings.json, mode 0600, written
  atomically. Set the local state to paired.
- Return 200 **{ "token": "<64 hex characters>", "expiresAt": null }**.

All pairing errors use the standard body in section 2. None of them removes a different
saved token.

If the confirmation response is lost, the user starts pairing again. Don't store pairing
responses in write receipts.

### Where the request appears (local frontend work required)

- **Dashboard overlay:** add a pairing overlay to the local dashboard, shared by the
  browser at localhost and the Electron window. It shows the match code, the requesting
  site (nightscreen.wherekevin.is), a countdown, **Approve**, and **Not me**. It calls
  the local-only long poll below. It opens when state becomes pending, updates
  immediately when a new start replaces the request, and closes on paired. On cancelled
  or expired it closes as well. Don't render it in the hosted frontend or on /remote.
- If the local dashboard is not open, the hosted pairing screen offers a link to open
  http://localhost:3847 so the user can approve there.

To show the requesting site, the local-only pending response also includes origin while
pending.

### GET /api/pairing/pending?since=<version>&wait=25 (local only)

Long poll, not SSE. The initial request omits since and returns immediately. Subsequent
requests pass the last version. If since differs from the current version, return
immediately; otherwise hold the request until the state changes or 25 seconds pass, then
return the current state. wait is in seconds, from 0 to 25, and defaults to 25.
Invalid values return 400 bad_request. Clean up listeners and timers when the client
disconnects or the server shuts down.

    {
      "version": "3f9a1c2e-4",
      "state": "pending",
      "code": "ABC234",
      "expiresAt": "2026-12-28T23:38:00.000Z",
      "origin": "https://nightscreen.wherekevin.is",
      "pairedBrowsers": 1
    }

state is one of idle, pending, paired, cancelled or expired. code, expiresAt and origin
are present only while pending. pairedBrowsers is always present: the number of browsers
holding an unrevoked hosted token. The local connect screen uses it to send an already
paired user straight to the hosted site, and the paired state to redirect after pairing.
A code exists only after the hosted site calls POST /api/pairing/start; until then the
local screen shows idle and points the user at the hosted site. The local dashboard starts another long poll immediately
after each response, with backoff if the server is unreachable. Never include the token.

### DELETE /api/pairing/pending (local only)

**Cancel** on the local overlay, with no body. Invalidates the current pending code, changes state to
cancelled and wakes waiting long polls. Returns 200 with the same shape as
GET /api/pairing/pending. If nothing is pending, leaves the state unchanged and returns
it.

Both /api/pairing/pending methods are local-only: require a loopback Host and the existing
proxy PIN or internal-token check. Allow only the same origin; reject foreign origins and
Sec-Fetch-Site cross-site or same-site with 403 same_origin_only. Use rejectCrossSite
for DELETE. Don't attach cross-origin CORS headers.

### Token storage and authentication

Tokens don't expire on a timer; they last until revoked. Store the token in
localStorage under nightscreen.hosted-pairing-token, otherwise keep it in memory for
that tab. Sync tabs with the storage event. Never send a token to Cloudflare.

A hosted token is accepted only from the origin it was issued to. Read the pairing file
on each request so revocation and the separate proxy/route bundles see the same state.
The internal .internal-token is never accepted as a substitute for a hosted pairing token
on browser requests and is never returned to the website.

### DELETE /api/pairing (new)

- Hosted caller with a valid token: revoke that browser's token.
- Local same-origin dashboard, on a loopback Host and subject to the existing PIN check: revoke all hosted
  pairings, cancel any pending code, and atomically replace data/.setup-token,
  invalidating previously copied setup tokens.
  Expose this as a "Disconnect hosted browsers" control in the local Settings.
- Return 200 { "revoked": <number> }.
- Keep revoked token hashes for 30 days so the next request returns pairing_revoked.
  After that, or for an unknown token, return pairing_invalid. Both lead to state 4.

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

- Allowed origin, documented path, a method that path has, and allowed headers: return **204** with
  the CORS headers above plus:
  - Access-Control-Allow-Methods: GET, POST, PUT, PATCH, DELETE, OPTIONS
  - Access-Control-Allow-Headers: Content-Type, X-Nightscreen-Setup-Token, X-Nightscreen-API-Version, Idempotency-Key
  - Access-Control-Max-Age: 600
- Disallowed origin or null: **403** origin_not_allowed, without CORS headers.
- Unsupported method or header: **403** forbidden, with CORS headers for an allowed origin.
- Unknown API path: **404** not_found, with CORS headers for an allowed origin.
- Preflight on /api/setup/token or /api/pairing/pending from a foreign origin: **403** same_origin_only.

Actual requests: check Host, then origin. If the origin is an allowed cross-origin one,
require the hosted token and API version before invoking the handler. Don't fall back to
the PIN cookie or internal token for cross-origin requests. Public exceptions are
GET /api/version, POST /api/pairing/start, POST /api/pairing/confirm, and the transitional setup-status read in section 3.
Reject any other cross-origin request to /api/* with 403. If Origin is absent but
Sec-Fetch-Site is cross-site or same-site, reject the API request as well.

## 6. Interrupted writes

Required for every hosted POST, PUT, PATCH and DELETE under the shelf, settings, playback,
source, access and setup endpoints below. Not used for pairing start, confirm, or DELETE /api/pairing, so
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

    cd "$HOME/nightscreen" && git pull --ff-only && npm ci && npm run build

Default checkout, Windows PowerShell:

    cd "$HOME\nightscreen"; if ($?) { git pull --ff-only; if ($LASTEXITCODE -eq 0) { npm.cmd ci; if ($LASTEXITCODE -eq 0) { npm.cmd run build } } }

Custom folder: run the same commands from that checkout. The installers use
NIGHTSCREEN_DIR or the current checkout. Older installs may be in another folder. A paired browser gets installDir from GET /api/status and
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
| src/app/unlock/page.tsx | Reads next and sanitizes it with safeNextPath | No hosted unlock page; hosted users pair with a code |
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

- Local dashboard pairing overlay: new GET /api/pairing/pending long poll, up to 25 seconds per request; not used by the hosted site.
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
| GET /api/displays | none | {displays: Display[], openOn: string \| null} | enumeration failure: empty displays, never 500 |
| PUT /api/displays | {openOn: string \| null} | {displays, openOn} | 400 invalid openOn (not string/null, empty, or longer than 128) |

Display: `{ id, label, primary }`. `id` is the name mpv takes with `--screen-name`. When two connected displays would share a label, each of those labels becomes `<label> · <id>`; unique labels stay as they are. On macOS, `id` is the display name. If two displays share that name and have distinct serials, `id` is mpv's uniqueName (`Name (serial)`), which `--screen-name` still matches. If the serial is missing or the same on both, mpv cannot tell them apart: both stay listed with the shared name, and `--screen-name` opens whichever screen comes first.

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
| POST /api/unlock | {pin} | local only: {ok: true} and PIN cookie | Not exposed cross-origin; hosted pairing uses a local code |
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
| 3. First-time pairing | The initial Connect screen calls POST /api/pairing/start only after a click. Then use the pairing substates below. |
| 3a. Enter code | Show one input and a countdown from expiresAt. Accept typing and pasting, including lowercase, spaces and a hyphen. Submit POST /api/pairing/confirm {id, code}. On success save the token and call GET /api/status. |
| 3b. Wrong code | 400 code_mismatch: stay on the enter-code screen, keep the same pairing id, clear or select the input and show that the code didn't match. |
| 3c. Expired, cancelled or replaced | When the countdown reaches zero, or on 410 code_expired: disable the input and show **Get a new code**, which calls POST /api/pairing/start. |
| 3d. Cancelled on this computer | 410 code_expired after the local user cancels; the hosted site shows the same screen as 3c with neutral copy: the code is no longer valid. |
| 3e. Too many attempts | 429 rate_limited from start or confirm: disable submission until retryAfterSeconds elapses. Then offer **Get a new code**; don't retry automatically. |
| 3f. Pairing refused | 403 from start or confirm: show that Nightscreen didn't connect this browser, with Retry and the local dashboard link. |
| 3g. Local pairing overlay | The local dashboard and Electron long-poll GET /api/pairing/pending. **Cancel** calls DELETE /api/pairing/pending. Success or closure follows the returned state. |
| 4. Pairing revoked or invalid | Any protected endpoint returning 401 pairing_revoked or pairing_invalid. **Connect again** starts a new code flow with POST /api/pairing/start; then follow 3a–3f. DELETE /api/pairing performs revocation. |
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
It may choose a port from 3847 to 3866 if 3847 is busy. The hosted site tries 3847 first,
then GET /api/version on the others. It sends a token only to the port that issued it, so
an app that moved has to be paired again.

**Static hosting:** build a separate static frontend for the #34 Cloudflare Worker in
hosted/. Serve / and /remote; the hosted /remote page uses the same pairing flow.
Next.js static export doesn't support the existing server pages, API routes and
src/proxy.ts, so don't switch the local build itself to output: "export". Exclude the
local-only unlock page from the hosted build or make its query handling client-side.
Serve assets, the manifest and icons from Cloudflare. Keep frame denial headers and add
a CSP allowing connections to any port on http://localhost and http://127.0.0.1, so the
site reaches a desktop app that moved ports. Don't deploy until Kevin says deploy.

## 12. Risks and open questions

- **Chromium:** Chrome 142 and later ask for Local Network Access permission. Sending
  Access-Control-Allow-Private-Network supports older Private Network Access preflights
  but doesn't replace the user's permission. Verify on peak in the browsers Kevin uses.
- **Safari and Firefox:** HTTPS-to-localhost HTTP behavior differs by browser and version.
  Safari has had WebKit issues with localhost content from HTTPS pages. A browser failure
  can't be fixed by more CORS headers; the local dashboard remains the fallback.
  Safari also blocks third-party cookies, another reason to use a header rather than cookies.
- **Port and address:** the server defaults to 127.0.0.1. localhost can resolve to IPv6
  ::1 first in some browsers. Verify localhost connectivity. The hosted CSP allows
  127.0.0.1 too. Don't automatically send tokens to other ports.
- **Code pairing:** a compromised hosted page could still start pairing and trick the user
  into entering the displayed code, or steal a token already stored in the browser. Another
  allowed origin can replace a pending code by starting again, within the rate limit.
  The local overlay shows which origin requested the code.
- **Approving the request:** if the local dashboard is not open, the user must open it.
  With Wi-Fi access on, that dashboard may itself require the PIN; Electron doesn't need it.
- **Local overlay implementation:** the local dashboard needs a new long-polling overlay.
  Each open local dashboard holds one request for up to 25 seconds; close it when the page
  unloads.
- **Old installs with Wi-Fi on:** their PIN-protected discovery is unreadable cross-origin,
  so they appear offline until updated locally.
- **Theme:** ns-theme is stored per origin. The hosted site starts with the system theme
  unless the user chooses a theme there.
- **Open PRs:** #32 changes the dashboard layout and #33 changes repository URLs; neither
  changes the API routes inventoried here. Rebuild the hosted frontend from main after
  both merge.

## 13. Browser playback (same origin on port 3847)

Watching from a browser on the LAN or Tailscale uses the local server, not
Stremio's port 11470. These routes use the same PIN cookie / internal token
as the rest of the panel. When a PIN is set, a request whose Host is not
`localhost`, `127.0.0.1` or `::1` must enter it, even if the server is bound
to loopback. They are not hosted-site endpoints.

Playback is takeover only: either mpv or one browser holds the picture. There
is no sync mode. Takeover commits only when the browser reports first playable
data; mpv keeps playing while the browser is preparing. Cancel or failure
leaves ownership unchanged.

`GET /api/status` includes `playback` (same body as `GET /api/playback`).
Poll that as a fallback if the event stream drops.

### GET /api/playback

```
{ "target": "mpv" | "browser", "device"?: "iphone", "launchId"?: "...", "startAtSec"?: 0,
  "browser"?: { "phase": "preparing" | "ready" | "failed", "mode"?: "direct" | "hls",
    "idle"?: true, "seekable": boolean, "readyRanges": [{ "start", "end" }] | null,
    "error"?: { "code", "message" } } }
```

`device` is the short label from takeover: the client may send one, otherwise
the server derives it from the User-Agent (`iphone`, `mac`, …). There is no
naming flow. `browser.phase` is `preparing`
until the browser reports first playable data, `ready` after that, `failed`
with an error code when probe, HLS start, or preparing fails. While
`preparing`, `mode` is set once the probe decides: `direct` means the UI can
say "Loading from Peak"; `hls` means "Preparing on Peak". Preparing times out
after 60 seconds (`prepare_timeout`). `seekable` is whether the current media
can be sought. `readyRanges` are seconds the server knows are ready; HLS
ranges are `null` when they cannot be determined.

If the browser sends no heartbeat for about 30 seconds (phone locked, tab
closed), Nightscreen saves the last position, marks the session paused/idle,
and does not start mpv again.

Error codes: `probe_failed`, `hls_failed`, `stream_server_down`, `no_launch`,
`stale_launch`, `unsupported`, `prepare_timeout`.

### GET /api/playback/events

Server-sent events. Each `playback` event is a `PlaybackStatus` body. The
current status is sent on connect, then again when target, device, or phase
changes. Keep polling `GET /api/playback` or `GET /api/status` as a fallback.

### POST /api/playback

`{ "target": "browser", "device"?: "iphone" }` starts a takeover. mpv keeps
playing until the browser's first playable heartbeat. `{ "target": "mpv" }`
cancels a pending takeover, or hands back if the browser already holds
playback: mpv resumes at the browser's last reported position.

400 if `target` is missing or `device` isn't a short label.

### POST /api/stream/probe

Body: `{ launchId, formats, videoCodecs, audioCodecs, maxAudioChannels }` —
the browser's own capabilities.

Success:

```
{
  "mode": "direct" | "hls",
  "url": "/api/stream/<launchId>/direct" | "/api/stream/<launchId>/file" | "/api/stream/<launchId>/hls/master.m3u8",
  "subtitles": [{ "id", "lang"?, "title"?, "default", "url", "format": "ass" | "srt" | "vtt" | "text" }],
  "fonts": [{ "name"?, "url" }],
  "audioTracks": [{ "id", "lang"?, "title"?, "channels"?, "default" }],
  "seekable": boolean,
  "readyRanges": [{ "start", "end" }] | null,
  "startAtSec": number
}
```

- Direct only when the probe says the container and codecs are supported, there
  are no embedded subtitles, and fewer than two audio tracks. Otherwise HLS.
- Probe or HLS start failures are explicit 502s (or 409 for a stale/missing
  launch). There is no silent fallback.
- Subtitle `url`s are same-origin. ASS/SSA is raw `.ass` at
  `.../hls/source/subtitle/<id>.ass` with `format: "ass"`. Nightscreen extracts
  that track itself (`ffmpeg -map 0:s:<n> -c:s copy -f ass`) because Stremio
  4.20.12 has no `/hlsv2/<session>/source/subtitle/<id>.ass` route. Other text
  tracks (SRT and similar) keep the hlsv2 VTT playlist
  (`.../hls/subtitle<id>.m3u8`). On the legacy Stremio API those plain-text
  tracks are extracted to WebVTT at `.../hls/subtitle<id>.vtt`. A subtitle or
  font URL is omitted when the body would be empty or an error, including when
  ffmpeg/ffprobe are missing. Image subtitles such as PGS are omitted. Fonts
  are MKV attachments (ttf/otf) listed from ffprobe and served at
  `.../hls/source/attachment/<streamIndex>` for JASSUB.
- `startAtSec` is always present (0 from the beginning). Stremio's `/hlsv2`
  master URL has no start/offset query: seeking is the client's job. The
  browser must seek to `startAtSec` after the stream is playable, and can
  place the scrubber there during preparing.
- HLS `url` is a single master playlist for Safari native HLS and hls.js.
  On hlsv2, changing audio is `POST /api/stream/audio`: the server restarts
  conversion at the current position and phase goes back to `preparing`.
  On the legacy Stremio API, a remux master already lists each audio track as
  an alternate rendition, so the client switches with hls.js `audioTrack` /
  Safari `audioTracks` and the POST does not restart conversion. A legacy
  transcode (`stream-q-*`) muxes the default audio into the video segments.
- A successful probe leaves phase `preparing` until the first playable
  heartbeat.
- Legacy VOD playlists list every segment and end with `#EXT-X-ENDLIST`, so
  probe reports `seekable: true`. The browser still seeks to `startAtSec`.

Probe, HLS start, playlist fetch, and playlist-ref mapping go through
`BrowserHlsSource` in `src/lib/hls-source.ts`. Stremio is probed once and the
API is cached: `/hlsv2/probe` when that route answers, otherwise the legacy
routes on servers such as 4.19.0 (`GET /probe?url=`, `/{infoHash}/{idx}/master.m3u8`,
`stream-N` remux, `stream-q-720` transcode). Routes do not call Stremio
directly, so a later Nightscreen ffmpeg source can replace it without route
changes. That ffmpeg path is not in this change.

On peak, Stremio desktop 4.4.183 bundles streaming server 4.19.0, which has
no `/hlsv2` routes (`/hlsv2/probe` is an empty 500). Failures stay explicit.

### GET /api/stream/:launchId/direct

Byte-range proxy of the current (or just-previous) launch's torrent or addon
URL. Forwards `Range` / `If-Range` and returns the upstream status, including
206. 404 if the launch isn't current or recent. Never takes a URL from the
client.

### GET /api/stream/:launchId/file

The prepared local library file for that launch, with Range. The path is never
taken from the request. 404 if the launch isn't a local file.

### GET /api/stream/:launchId/hls/<path>

Playlists, segments, extracted `source/subtitle/<n>.ass`, text-track VTT
playlists and extracted `source/attachment/<n>` for the HLS session created by
probe. Legacy sessions also allow `stream-<n>.m3u8`, `stream-<n>/<seg>.ts`,
`stream-q-<quality>.m3u8`, `stream-q-<quality>/<seg>.ts` and extracted
`subtitle<n>.vtt`. Playlist URLs are rewritten onto this origin. Unknown paths,
`..`, and URLs that aren't this launch's session are refused. The client never
supplies the upstream URL. A listed subtitle or font URL is never an empty body.

### POST /api/stream/report

Requires `launchId`. Stale ids are ignored by the orchestrator (same guard as
mpv exit reports).

- `{ action: "heartbeat", launchId, position, duration?, paused, buffering, volume? }`
- `{ action: "ended" | "failed", launchId }`
- `{ action: "closed", launchId, position?, duration? }`

Heartbeats are accepted while a takeover is preparing or the browser holds
playback. The first heartbeat that is not buffering, after a successful probe,
commits takeover: mpv stops and `target` becomes `browser`. 409 if playback
isn't in the browser and no takeover is pending, or a heartbeat names another
launch. `ended` during a pending takeover is refused; `failed` or `closed`
cancels the takeover and leaves mpv playing.

### POST /api/stream/audio

`{ "launchId", "audioTrack" }` — HLS only. On hlsv2 this restarts conversion
at the current position, returns the same shape as probe (including
`startAtSec`), and sets phase back to `preparing`. The browser must seek to
`startAtSec`. On a legacy remux master the audio tracks are already separate
renditions, so this records the choice and returns the probe shape without
restarting.

### GET /api/stream/commands?launchId=&after=

`{ commands: [{ seq, action: "pause"|"play"|"seek"|"volume"|"skip", value? }] }`
Phone-remote `POST /api/player` enqueues these while the target is browser.
`GET /api/player` then reads the last heartbeat.

### Access notes

- Tailscale names belong in `NIGHTSCREEN_ALLOWED_HOSTS` (`*.ts.net` for Serve).
  A PIN is required when the Host is not a loopback name, even if the server
  is bound to loopback.
- Port 11470 is never exposed by Nightscreen; the proxy fetches it on loopback.
  Stremio's own server on peak listens on all interfaces (`*:11470`). This
  change does not alter that.
- A local-file probe lets Stremio read `/api/stream/:launchId/file?k=<launch key>`
  without the PIN, and only when the Host is a loopback name. The key is per
  launch and is not sent to the browser.
