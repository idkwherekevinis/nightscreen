import fs from "fs"
import os from "os"
import path from "path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { HOSTED_ENDPOINTS } from "@/lib/hosted-api"
import { issueToken, revokeToken } from "@/lib/hosted-pairings"
import { pairingToken } from "@/lib/setup"
import { DEFAULT_STORE, type AppStore } from "@/lib/types"

/** Every lib call that does real work, so a refused request can be shown to reach none. */
const reached = vi.hoisted(() => [] as string[])
const lib = vi.hoisted(
  () =>
    (name: string, result: unknown = {}) =>
    async () => {
      reached.push(name)
      return result
    },
)

let memStore: AppStore
vi.mock("@/lib/store", () => ({
  readStore: async () => {
    reached.push("readStore")
    return structuredClone(memStore)
  },
  updateStore: async (mutator: (s: AppStore) => AppStore | void) => {
    reached.push("updateStore")
    const current = structuredClone(memStore)
    memStore = structuredClone(mutator(current) ?? current)
    return structuredClone(memStore)
  },
}))
vi.mock("@/lib/log", () => ({ logEvent: () => undefined }))
vi.mock("@/lib/pairing", () => ({ cancelPairing: () => undefined }))
vi.mock("@/lib/screen", () => ({
  resumeIfScreenWoke: lib("resumeIfScreenWoke"),
  getScreen: lib("getScreen", { available: true, on: true, pausedByScreenOff: false }),
  screenOff: lib("screenOff"),
  screenOn: lib("screenOn"),
}))
vi.mock("@/lib/health", () => ({ runHealthCheck: lib("runHealthCheck") }))
vi.mock("@/lib/cinemeta", () => ({
  searchTitles: lib("searchTitles", []),
  getSeriesMeta: lib("getSeriesMeta", { id: "tt9", name: "Nine" }),
  getMovieMeta: lib("getMovieMeta", { id: "tt9", name: "Nine" }),
  episodesFromMeta: () => [{}],
  movieAsEpisode: () => ({}),
  parseRuntimeMinutes: () => 24,
  seriesRuntimeMinutes: () => 24,
}))
vi.mock("@/lib/discover", () => ({ discover: lib("discover", []) }))
vi.mock("@/lib/upcoming", () => ({
  getUpcoming: lib("getUpcoming", { events: [], stale: false, refreshedAt: null }),
}))
vi.mock("@/lib/upcoming-anilist", () => ({ searchAniList: lib("searchAniList", []) }))
vi.mock("@/lib/tmdb", () => ({ searchTmdb: lib("searchTmdb", []) }))
vi.mock("@/lib/orchestrator", () => ({
  playableFor: lib("playableFor", []),
  NotPlayingError: class extends Error {},
  ChannelError: class extends Error {},
  startTv: lib("startTv", { shows: [] }),
  playerEnded: lib("playerEnded", { shows: [] }),
  playerClosed: lib("playerClosed", { shows: [] }),
  playerFailed: lib("playerFailed", { shows: [] }),
  replanPicks: () => undefined,
  clearEpisodeCache: () => undefined,
  refreshPresence: () => undefined,
}))
vi.mock("@/lib/mpv-ipc", () => ({
  getPlaybackState: lib("getPlaybackState", null),
  togglePause: lib("togglePause"),
  seekBy: lib("seekBy"),
  changeVolume: lib("changeVolume"),
  skipCurrentRange: lib("skipCurrentRange"),
}))
vi.mock("@/lib/access", () => ({
  TOKEN_HEADER: "x-nightscreen-token",
  hasInternalToken: () => false,
  pinRequired: () => false,
  pinProblem: () => null,
  hashPin: () => null,
  readAccess: () => {
    reached.push("readAccess")
    return { lan: false, pin: null }
  },
  writeAccess: lib("writeAccess"),
}))
vi.mock("@/lib/setup", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/setup")>()),
  streamStatus: lib("streamStatus", { running: true, url: "http://127.0.0.1:11470", cors: true }),
  autostartStatus: lib("autostartStatus", { enabled: false, supported: true }),
  tailscaleStatus: lib("tailscaleStatus", { installed: false, loggedIn: false, state: "not_installed" }),
  setAutostart: lib("setAutostart", { enabled: true, supported: true }),
  stremioAction: lib("stremioAction", { state: "ok", log: "" }),
  installTailscale: lib("installTailscale", { state: "logged_in", nextStep: "" }),
  updateNightscreen: lib("updateNightscreen", { state: "ok", log: "" }),
}))

const routes = {
  version: await import("@/app/api/version/route"),
  pairing: await import("@/app/api/pairing/route"),
  receipt: await import("@/app/api/requests/[key]/route"),
  status: await import("@/app/api/status/route"),
  health: await import("@/app/api/health/route"),
  search: await import("@/app/api/search/route"),
  discover: await import("@/app/api/discover/route"),
  shows: await import("@/app/api/shows/route"),
  show: await import("@/app/api/shows/[id]/route"),
  shelf: await import("@/app/api/shelf/route"),
  channels: await import("@/app/api/channels/route"),
  channel: await import("@/app/api/channels/[id]/route"),
  policy: await import("@/app/api/policy/route"),
  lineup: await import("@/app/api/lineup/route"),
  upcoming: await import("@/app/api/upcoming/route"),
  searchMatches: await import("@/app/api/upcoming/match/route"),
  match: await import("@/app/api/upcoming/match/[showId]/route"),
  sources: await import("@/app/api/sources/route"),
  access: await import("@/app/api/access/route"),
  tv: await import("@/app/api/tv/route"),
  player: await import("@/app/api/player/route"),
  screen: await import("@/app/api/screen/route"),
  displays: await import("@/app/api/displays/route"),
  setupStatus: await import("@/app/api/setup/status/route"),
  autostart: await import("@/app/api/setup/autostart/route"),
  stremio: await import("@/app/api/setup/stremio/[action]/route"),
  tailscale: await import("@/app/api/setup/tailscale/install/route"),
  update: await import("@/app/api/setup/update/route"),
}

const HOSTED = "https://nightscreen.wherekevin.is"
const DEV = "http://localhost:3000"
const LOCAL = "http://localhost:3847"
const KEY = "0b5f6c1e-1a2b-4c3d-8e9f-001122334455"

type Route = {
  handler: (request: Request, context: never) => Promise<Response> | Response
  url?: string
  params?: Record<string, string>
  body?: unknown
}

/** One per endpoint that takes a token. */
const TOKEN_ROUTES: Record<string, Route> = {
  "DELETE /api/pairing": { handler: routes.pairing.DELETE },
  "GET /api/requests/:key": { handler: routes.receipt.GET, params: { key: KEY } },
  "GET /api/status": { handler: routes.status.GET },
  "GET /api/health": { handler: routes.health.GET },
  "GET /api/search": { handler: routes.search.GET, url: "/api/search?q=frieren" },
  "GET /api/discover": { handler: routes.discover.GET },
  "POST /api/shows": { handler: routes.shows.POST, body: { imdbId: "tt9999999" } },
  "PATCH /api/shows/:id": { handler: routes.show.PATCH, params: { id: "a" }, body: { enabled: false } },
  "DELETE /api/shows/:id": { handler: routes.show.DELETE, params: { id: "a" } },
  "GET /api/shelf": { handler: routes.shelf.GET },
  "POST /api/shelf": {
    handler: routes.shelf.POST,
    body: { shelf: { format: "nightscreen-shelf", version: 1, shows: [{ imdbId: "tt9999999", name: "Nine" }] } },
  },
  "POST /api/channels": { handler: routes.channels.POST, body: { name: "Weekend" } },
  "PATCH /api/channels/:id": { handler: routes.channel.PATCH, params: { id: "ch-a" }, body: { name: "Cosy" } },
  "DELETE /api/channels/:id": { handler: routes.channel.DELETE, params: { id: "ch-a" } },
  "GET /api/policy": { handler: routes.policy.GET },
  "GET /api/lineup": { handler: routes.lineup.GET },
  "PUT /api/lineup": { handler: routes.lineup.PUT, body: { channelId: null, entries: [], revision: 0 } },
  "GET /api/upcoming": { handler: routes.upcoming.GET },
  "GET /api/upcoming/match": { handler: routes.searchMatches.GET, url: "/api/upcoming/match?q=frieren" },
  "PUT /api/upcoming/match/:showId": {
    handler: routes.match.PUT, params: { showId: "a" }, body: { catalogId: null },
  },
  "PUT /api/policy": { handler: routes.policy.PUT, body: {} },
  "GET /api/sources": { handler: routes.sources.GET },
  "POST /api/sources": { handler: routes.sources.POST, body: { rescan: true } },
  "PUT /api/sources": { handler: routes.sources.PUT, body: { sources: [] } },
  "DELETE /api/sources": { handler: routes.sources.DELETE },
  "GET /api/access": { handler: routes.access.GET },
  "PUT /api/access": { handler: routes.access.PUT, body: { lan: false } },
  "POST /api/tv": { handler: routes.tv.POST, body: { action: "start" } },
  "GET /api/player": { handler: routes.player.GET },
  "POST /api/player": { handler: routes.player.POST, body: { action: "pause" } },
  "GET /api/screen": { handler: routes.screen.GET },
  "POST /api/screen": { handler: routes.screen.POST, body: { action: "off" } },
  "GET /api/displays": { handler: routes.displays.GET },
  "PUT /api/displays": { handler: routes.displays.PUT, body: { openOn: null } },
  "GET /api/setup/status": { handler: routes.setupStatus.GET },
  "PUT /api/setup/autostart": { handler: routes.autostart.PUT, body: { enabled: true } },
  "POST /api/setup/stremio/:action": { handler: routes.stremio.POST, params: { action: "start" }, body: {} },
  "POST /api/setup/tailscale/install": { handler: routes.tailscale.POST, body: {} },
  "POST /api/setup/update": { handler: routes.update.POST, body: {} },
}

type Options = {
  origin?: string | null
  token?: string
  headers?: Record<string, string>
  body?: unknown
  /** Next.js wraps `dynamic: 'auto'` handlers in a Proxy around NextRequest. */
  proxied?: boolean
}

/**
 * Next.js hands `dynamic: 'auto'` route handlers a Proxy around NextRequest so
 * it can track dynamic APIs. Cloning that object with `new Request(proxy)`
 * cannot read Request's private fields and throws.
 */
function asAutoDynamicRequest(request: Request): Request {
  return new Proxy(request, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
}

function call(endpoint: string, { origin = HOSTED, token, headers, body, proxied }: Options = {}) {
  const route = TOKEN_ROUTES[endpoint]!
  const [method, pattern] = endpoint.split(" ") as [string, string]
  const url = route.url ?? pattern.replace(/:(\w+)/g, (_, name: string) => route.params![name]!)
  const all = new Headers({ host: "localhost:3847", "x-nightscreen-api-version": "1" })
  if (origin !== null) all.set("origin", origin)
  // What a browser sends from the hosted site.
  if (origin === HOSTED) all.set("sec-fetch-site", "cross-site")
  if (token) all.set("x-nightscreen-setup-token", token)
  const sent = body ?? route.body
  if (sent !== undefined) all.set("content-type", "application/json")
  for (const [name, value] of Object.entries(headers ?? {})) all.set(name, value)
  const request = new Request(LOCAL + url, {
    method,
    headers: all,
    body: sent === undefined ? undefined : JSON.stringify(sent),
  })
  return route.handler(proxied ? asAutoDynamicRequest(request) : request, {
    params: Promise.resolve(route.params ?? {}),
  } as never)
}

let dir: string

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "nightscreen-hosted-"))
  process.env.NIGHTSCREEN_DATA_DIR = dir
  reached.length = 0
  memStore = structuredClone({
    ...DEFAULT_STORE,
    shows: [
      { id: "a", imdbId: "tt1", name: "A", runtimeMinutes: 24, enabled: true, weight: 1, episodeCount: 1, addedAt: "" },
    ],
    channels: [{ id: "ch-a", name: "Comfy", showIds: ["a"] }],
  })
})

afterEach(() => {
  vi.unstubAllEnvs()
  delete process.env.NIGHTSCREEN_DATA_DIR
  fs.rmSync(dir, { recursive: true, force: true })
})

async function expectRefused(res: Response, status: number, code: string, cors: string | null, why: string) {
  expect([res.status, (await res.json()).error.code], why).toEqual([status, code])
  expect(res.headers.get("access-control-allow-origin"), why).toBe(cors)
  expect(reached, why).toEqual([])
}

it("covers every hosted endpoint that takes a token", () => {
  const open = ["GET /api/version", "POST /api/pairing/start", "POST /api/pairing/confirm"]
  expect(Object.keys(TOKEN_ROUTES).sort()).toEqual(HOSTED_ENDPOINTS.filter((e) => !open.includes(e)).sort())
})

describe.each(Object.keys(TOKEN_ROUTES))("%s from the hosted site", (endpoint) => {
  it("accepts a paired token", async () => {
    const res = await call(endpoint, { token: issueToken(HOSTED) })
    const text = await res.text()
    expect(res.status, text).toBe(200)
    expect(res.headers.get("access-control-allow-origin")).toBe(HOSTED)
    expect(res.headers.get("cache-control")).toBe("no-store")
    // These two answer without any lib work.
    if (!["DELETE /api/pairing", "GET /api/requests/:key"].includes(endpoint)) {
      expect(reached.length).toBeGreaterThan(0)
    }
  })

  it("refuses everyone else before doing anything", async () => {
    const token = issueToken(HOSTED)
    await expectRefused(await call(endpoint), 401, "pairing_required", HOSTED, "no token")
    await expectRefused(await call(endpoint, { token: pairingToken() }), 401, "pairing_invalid", HOSTED, "setup token")
    await expectRefused(await call(endpoint, { token: issueToken(DEV) }), 401, "pairing_invalid", HOSTED, "other origin")
    const evil = await call(endpoint, { token, origin: "https://evil.example" })
    expect(evil.status, "evil origin").toBe(403)
    expect(evil.headers.get("access-control-allow-origin")).toBeNull()
    expect(reached).toEqual([])
    await expectRefused(
      await call(endpoint, { token, headers: { host: "tv.local:3847" } }),
      403,
      "localhost_only",
      HOSTED,
      "LAN host",
    )
    revokeToken(token, HOSTED)
    await expectRefused(await call(endpoint, { token }), 401, "pairing_revoked", HOSTED, "revoked")
  })
})

const errorOf = async (res: Response) => [res.status, (await res.json()).error.code]

describe("local callers", () => {
  it.each(Object.keys(TOKEN_ROUTES).filter((e) => !e.includes("/api/setup/") && !e.includes("requests")))(
    "%s still works with no Origin and no token",
    async (endpoint) => {
      const res = await call(endpoint, { origin: null })
      expect(res.status, await res.clone().text()).toBe(200)
      expect(res.headers.get("access-control-allow-origin")).toBeNull()
      expect(res.headers.get("x-nightscreen-api-version")).toBeNull()
    },
  )

  it("refuses a cross-site read with no Origin", async () => {
    for (const site of ["cross-site", "same-site"]) {
      const res = await call("GET /api/status", { origin: null, headers: { "sec-fetch-site": site } })
      expect(res.status, site).toBe(403)
    }
    expect(reached).toEqual([])
  })

  it("still needs .setup-token to change setup", async () => {
    const refused = await call("PUT /api/setup/autostart", { origin: null, token: issueToken(HOSTED) })
    expect(await errorOf(refused)).toEqual([401, "pairing_required"])
    expect(reached).toEqual([])
    expect((await call("PUT /api/setup/autostart", { origin: null, token: pairingToken() })).status).toBe(200)
  })
})

describe("GET /api/status", () => {
  const status = async (options: Options) => (await call("GET /api/status", options)).json()

  it("never sends the TMDB token to a paired or local browser", async () => {
    memStore.policy.tmdbKey = "private"
    for (const options of [{ token: issueToken(HOSTED) }, { origin: null }]) {
      const result = await status(options)
      expect(result.policy.tmdbKeySet).toBe(true)
      expect(JSON.stringify(result)).not.toContain("private")
    }
  })

  it("tells the hosted site the remote addresses and the folder", async () => {
    vi.stubEnv("NIGHTSCREEN_APP_ROOT", "/srv/nightscreen")
    const hosted = await status({ token: issueToken(HOSTED) })
    expect(hosted.installDir).toBe("/srv/nightscreen")
    expect(hosted.remoteUrls).toEqual(expect.any(Array))
    for (const url of hosted.remoteUrls) expect(url).toMatch(/^http:\/\/[\d.]+:3847\/remote$/)

    const local = await status({ origin: null })
    expect(local).not.toHaveProperty("installDir")
    expect(local).not.toHaveProperty("remoteUrls")
  })

  it("gives no folder for the desktop app", async () => {
    vi.stubEnv("NIGHTSCREEN_DESKTOP", "1")
    expect((await status({ token: issueToken(HOSTED) })).installDir).toBeNull()
  })
})

describe("POST /api/tv", () => {
  it.each(["ended", "closed", "failed"])("keeps %s for this computer", async (action) => {
    const hosted = await call("POST /api/tv", { token: issueToken(HOSTED), body: { action } })
    expect(await errorOf(hosted)).toEqual([400, "bad_request"])
    expect(reached).toEqual([])
    expect((await call("POST /api/tv", { origin: null, body: { action } })).status).toBe(200)
  })

  it("still wants JSON from the hosted site", async () => {
    const res = await call("POST /api/tv", { token: issueToken(HOSTED), headers: { "content-type": "text/plain" } })
    expect(res.status).toBe(415)
    expect(reached).toEqual([])
  })
})

describe("setup from the hosted site", () => {
  const old = { "x-nightscreen-api-version": "" }

  it("reads status with neither token nor version, for the old landing page", async () => {
    const request = new Request(LOCAL + "/api/setup/status", { headers: { host: "localhost:3847", origin: HOSTED } })
    const res = await routes.setupStatus.GET(request)
    expect(res.status).toBe(200)
    expect(res.headers.get("access-control-allow-origin")).toBe(HOSTED)
  })

  it("wants both once either is sent", async () => {
    const bare = await call("GET /api/setup/status")
    expect(await errorOf(bare)).toEqual([401, "pairing_required"])
    const unversioned = await call("GET /api/setup/status", { token: issueToken(HOSTED), headers: old })
    expect(unversioned.status).toBe(426)
  })

  it("updates across API versions, but only with a token", async () => {
    const newer = { "x-nightscreen-api-version": "2" }
    expect(await errorOf(await call("POST /api/setup/update", { headers: newer }))).toEqual([401, "pairing_required"])
    expect(reached).toEqual([])
    const res = await call("POST /api/setup/update", { token: issueToken(HOSTED), headers: newer })
    expect(res.status).toBe(200)
    expect(reached).toEqual(["updateNightscreen"])
  })

  it("keeps other setup actions to the matching API version", async () => {
    const res = await call("POST /api/setup/tailscale/install", {
      token: issueToken(HOSTED),
      headers: { "x-nightscreen-api-version": "2" },
    })
    expect(res.status).toBe(426)
    expect(reached).toEqual([])
  })
})

describe("hosted upcoming through Next's auto-dynamic Request proxy", () => {
  it.each([
    "GET /api/upcoming",
    "GET /api/upcoming/match",
    "PUT /api/upcoming/match/:showId",
  ] as const)("%s matches the local response", async (endpoint) => {
    const token = issueToken(HOSTED)
    const hosted = await call(endpoint, { token, proxied: true })
    const hostedBody = await hosted.text()
    const local = await call(endpoint, { origin: null })
    expect(hosted.status, hostedBody).toBe(local.status)
    expect(hostedBody).toBe(await local.text())
    expect(hosted.headers.get("access-control-allow-origin")).toBe(HOSTED)
  })
})
