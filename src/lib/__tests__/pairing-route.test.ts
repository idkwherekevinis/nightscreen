import fs from "fs"
import os from "os"
import path from "path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const shown: string[] = []
vi.mock("@/lib/mpv-ipc", () => ({
  showText: async (text: string) => {
    shown.push(text)
    throw new Error("mpv is not running")
  },
}))

const { GET: version } = await import("@/app/api/version/route")
const { POST: startRoute } = await import("@/app/api/pairing/start/route")
const { POST: confirmRoute } = await import("@/app/api/pairing/confirm/route")
const { DELETE: revoke } = await import("@/app/api/pairing/route")
const { GET: pending, DELETE: cancel } = await import("@/app/api/pairing/pending/route")
const { POST: approveRoute } = await import("@/app/api/pairing/approve/route")
const { GET: receipt } = await import("@/app/api/requests/[key]/route")
const { GET: setupToken } = await import("@/app/api/setup/token/route")
const { resetPairing } = await import("@/lib/pairing")
const { pairingToken } = await import("@/lib/setup")

const HOSTED = "https://nightscreen.wherekevin.is"
const DEV = "http://localhost:3000"
const LOCAL = "http://localhost:3847"
const KEY = "0b5f6c1e-1a2b-4c3d-8e9f-001122334455"

let dir: string

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "nightscreen-pairing-"))
  process.env.NIGHTSCREEN_DATA_DIR = dir
  shown.length = 0
  resetPairing()
  vi.useFakeTimers()
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"))
})

afterEach(() => {
  resetPairing()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  delete process.env.NIGHTSCREEN_DATA_DIR
  fs.rmSync(dir, { recursive: true, force: true })
})

type Options = {
  method?: string
  origin?: string | null
  headers?: Record<string, string>
  body?: string
  signal?: AbortSignal
}

function req(url: string, { method = "GET", origin = HOSTED, headers, body, signal }: Options = {}) {
  const all = new Headers({ host: "localhost:3847", "x-nightscreen-api-version": "1", ...headers })
  if (origin !== null) all.set("origin", origin)
  return new Request(LOCAL + url, { method, headers: all, body, signal })
}

const json = { "content-type": "application/json" }

function start(options: Options = {}) {
  return startRoute(req("/api/pairing/start", { method: "POST", body: "{}", headers: json, ...options }))
}

function confirm(body: unknown, options: Options = {}) {
  return confirmRoute(
    req("/api/pairing/confirm", { method: "POST", body: JSON.stringify(body), headers: json, ...options }),
  )
}

async function localState(query = "") {
  return (await pending(req("/api/pairing/pending" + query, { origin: null }))).json()
}

async function begin(options: Options = {}) {
  const { id } = await (await start(options)).json()
  const { code } = await localState()
  return { id: id as string, code: code as string }
}

async function pair(origin = HOSTED): Promise<string> {
  const attempt = await begin({ origin })
  return (await (await confirm(attempt, { origin })).json()).token
}

const wrong = (code: string) => (code === "222222" ? "333333" : "222222")

async function errorOf(res: Response) {
  return [res.status, (await res.json()).error.code]
}

function lookup(token: string | null, origin = HOSTED, key = KEY) {
  const headers: Record<string, string> = token ? { "x-nightscreen-setup-token": token } : {}
  return receipt(req("/api/requests/" + key, { origin, headers }), { params: Promise.resolve({ key }) })
}

describe("GET /api/version", () => {
  it("describes this install", async () => {
    const res = await version(req("/api/version", { headers: {} }))
    expect(await res.json()).toEqual({
      app: "nightscreen",
      version: "0.1.0",
      apiVersion: 1,
      minApiVersion: 1,
      os: expect.stringMatching(/^(macos|linux|windows)$/),
      install: "checkout",
    })
    expect(res.headers.get("access-control-allow-origin")).toBe(HOSTED)
    expect(res.headers.get("cache-control")).toBe("no-store")
    expect(res.headers.get("x-nightscreen-api-version")).toBe("1")
    expect(res.headers.get("access-control-expose-headers")).toBe(
      "Content-Disposition, Retry-After, X-Nightscreen-API-Version, Idempotency-Replayed",
    )
  })

  it("answers the local UI and reports a desktop install", async () => {
    vi.stubEnv("NIGHTSCREEN_DESKTOP", "1")
    const res = await version(req("/api/version", { origin: null }))
    expect((await res.json()).install).toBe("desktop")
    expect(res.headers.get("access-control-allow-origin")).toBeNull()
  })
})

describe("pairing", () => {
  it("exchanges the code shown locally for a token", async () => {
    const started = await start()
    expect(started.status).toBe(200)
    const body = await started.json()
    expect(body).toEqual({ id: expect.any(String), expiresAt: "2026-01-01T00:02:00.000Z" })

    const local = await localState()
    expect(local).toMatchObject({ state: "pending", origin: HOSTED, expiresAt: body.expiresAt })
    expect(local.code).toMatch(/^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/)
    expect(shown).toEqual([expect.stringContaining(`${local.code.slice(0, 3)} ${local.code.slice(3)}`)])

    const typed = ` ${local.code.slice(0, 3).toLowerCase()}-${local.code.slice(3).toLowerCase()} `
    const res = await confirm({ id: body.id, code: typed })
    const paired = await res.json()
    expect(paired).toEqual({ token: expect.stringMatching(/^[a-f0-9]{64}$/), expiresAt: null })
    expect((await localState()).state).toBe("paired")

    const found = await lookup(paired.token)
    expect(found.status).toBe(200)
    expect(await found.json()).toEqual({ state: "unknown" })

    const file = path.join(dir, ".hosted-pairings.json")
    expect(fs.readFileSync(file, "utf8")).not.toContain(paired.token)
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual([
      { hash: expect.stringMatching(/^[a-f0-9]{64}$/), origin: HOSTED, createdAt: "2026-01-01T00:00:00.000Z" },
    ])
    if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600)
  })

  it("refuses a wrong code, then gives up after five", async () => {
    const attempt = await begin()
    const bad = { id: attempt.id, code: wrong(attempt.code) }
    for (let i = 0; i < 4; i++) expect(await errorOf(await confirm(bad))).toEqual([400, "code_mismatch"])
    const fifth = await confirm(bad)
    expect(fifth.headers.get("retry-after")).toBe("60")
    expect(await fifth.json()).toEqual({
      error: { code: "rate_limited", message: "Too many attempts.", retryAfterSeconds: 60 },
    })
    expect(await errorOf(await confirm(attempt))).toEqual([410, "code_expired"])
    expect((await localState()).state).toBe("cancelled")
  })

  it("keeps the code usable when the token can't be saved", async () => {
    const attempt = await begin()
    const file = path.join(dir, ".hosted-pairings.json")
    fs.mkdirSync(path.join(file, "in-the-way"), { recursive: true })
    expect(await errorOf(await confirm(attempt))).toEqual([500, "internal_error"])
    fs.rmSync(file, { recursive: true })
    expect((await confirm(attempt)).status).toBe(200)
  })

  it("lets only one of two concurrent confirmations win", async () => {
    const attempt = await begin()
    const results = await Promise.all([confirm(attempt), confirm(attempt)])
    expect(results.map((r) => r.status).sort()).toEqual([200, 410])
  })

  it("expires, is single-use and can be replaced", async () => {
    const old = await begin()
    vi.setSystemTime(Date.now() + 120_000)
    expect(await errorOf(await confirm(old))).toEqual([410, "code_expired"])
    expect((await localState()).state).toBe("expired")

    const replaced = await begin()
    const current = await begin()
    expect(await errorOf(await confirm(replaced))).toEqual([410, "code_expired"])
    expect((await confirm(current)).status).toBe(200)
    expect(await errorOf(await confirm(current))).toEqual([410, "code_expired"])
  })

  it("only lets the origin that started confirm", async () => {
    const attempt = await begin()
    expect(await errorOf(await confirm(attempt, { origin: DEV }))).toEqual([410, "code_expired"])
    expect((await confirm(attempt)).status).toBe(200)
  })

  it("allows five starts per ten minutes and leaves the current code alone", async () => {
    for (let i = 0; i < 4; i++) await start()
    const current = await begin()
    vi.setSystemTime(Date.now() + 60_000)
    const sixth = await start()
    expect(sixth.status).toBe(429)
    expect(sixth.headers.get("retry-after")).toBe("540")
    expect((await sixth.json()).error).toMatchObject({ code: "rate_limited", retryAfterSeconds: 540 })
    expect((await confirm(current)).status).toBe(200)
    vi.setSystemTime(Date.now() + 540_000)
    expect((await start()).status).toBe(200)
  })

  it("allows ten confirmations per ten minutes, counting expired ones", async () => {
    for (let i = 0; i < 10; i++) expect((await confirm({ id: "nope", code: "222222" })).status).toBe(410)
    const attempt = await begin()
    const limited = await confirm(attempt)
    expect(limited.status).toBe(429)
    expect(limited.headers.get("retry-after")).toBe("600")
    expect((await localState()).state).toBe("pending")
  })

  it("refuses other origins, other hosts, old clients and bad bodies", async () => {
    for (const origin of ["https://evil.example", "null", "http://localhost:5173", null, LOCAL]) {
      expect(await errorOf(await start({ origin })), String(origin)).toEqual([403, "origin_not_allowed"])
    }
    expect((await start({ origin: "https://evil.example" })).headers.get("access-control-allow-origin")).toBeNull()
    expect(await errorOf(await start({ headers: { ...json, host: "tv.local:3847" } }))).toEqual([403, "localhost_only"])

    const old = await start({ headers: { ...json, "x-nightscreen-api-version": "" } })
    expect(old.status).toBe(426)
    expect((await old.json()).error).toMatchObject({ code: "api_incompatible", details: { apiVersion: 1 } })

    expect(await errorOf(await start({ headers: { "content-type": "text/plain" } }))).toEqual([415, "unsupported_media_type"])
    for (const body of ["not json", "[]", "null"]) {
      expect(await errorOf(await start({ body })), body).toEqual([400, "bad_request"])
    }
    expect(await errorOf(await confirm({ id: "x", code: 123456 }))).toEqual([400, "bad_request"])
    expect(await errorOf(await start({ body: JSON.stringify("x".repeat(70_000)) }))).toEqual([413, "payload_too_large"])
    expect((await localState()).state).toBe("idle")
  })
})

describe("approve pairing", () => {
  const approve = (version: unknown, options: Options = {}) =>
    approveRoute(
      req("/api/pairing/approve", { method: "POST", origin: LOCAL, body: JSON.stringify({ version }), headers: json, ...options }),
    )

  it("hands the hosted site a token once the local card is approved", async () => {
    const started = await (await start({ body: JSON.stringify({ match: "ABC234" }) })).json()
    expect(started.code).toBeUndefined()
    const local = await localState()
    expect(local).toMatchObject({ state: "pending", match: "ABC234" })

    const held = confirm({ id: started.id })
    expect((await approve(local.version)).status).toBe(200)
    const res = await held
    expect(res.status).toBe(200)
    const { token } = await res.json()
    expect(token).toMatch(/^[0-9a-f]{64}$/)
    expect(await localState()).toMatchObject({ state: "paired", pairedBrowsers: 1 })
  })

  it("keeps the hosted site waiting until the click, then gives up at 25 seconds", async () => {
    const { id } = await (await start()).json()
    const held = confirm({ id })
    await vi.advanceTimersByTimeAsync(25_000)
    const res = await held
    expect(res.status).toBe(202)
    expect(await res.json()).toEqual({ state: "waiting" })
    expect((await localState()).state).toBe("pending")
  })

  it("refuses a stale card, a cancelled request and an expired one", async () => {
    const first = await (await start()).json()
    const stale = (await localState()).version
    const second = await (await start()).json()
    expect(await errorOf(await approve(stale))).toEqual([410, "code_expired"])
    expect(await errorOf(await confirm({ id: first.id }))).toEqual([410, "code_expired"])

    await cancel(req("/api/pairing/pending", { method: "DELETE", origin: LOCAL }))
    expect(await errorOf(await confirm({ id: second.id }))).toEqual([410, "code_expired"])

    await start()
    const live = (await localState()).version
    await vi.advanceTimersByTimeAsync(120_000)
    expect(await errorOf(await approve(live))).toEqual([410, "code_expired"])
    expect((await localState()).pairedBrowsers).toBe(0)
  })

  it("can't be approved from another site, the hosted origin or another computer", async () => {
    await start()
    const { version } = await localState()
    for (const options of [
      { origin: HOSTED },
      { origin: "https://evil.example" },
      { headers: { ...json, "sec-fetch-site": "cross-site" } },
    ] as Options[]) {
      const res = await approve(version, options)
      expect(res.headers.get("access-control-allow-origin")).toBeNull()
      expect(await errorOf(res)).toEqual([403, "same_origin_only"])
    }
    expect(await errorOf(await approve(version, { headers: { ...json, host: "tv.local:3847" } }))).toEqual([
      403,
      "localhost_only",
    ])
    expect(await errorOf(await approve(123))).toEqual([400, "bad_request"])
    for (const match of ["abc234", "ABC23", "ABC2340", 7]) {
      expect(await errorOf(await start({ body: JSON.stringify({ match }) })), String(match)).toEqual([400, "bad_request"])
    }
    expect((await localState()).state).toBe("pending")
  })
})

describe("hosted tokens", () => {
  it("must be present, known and from the same origin", async () => {
    const token = await pair()
    expect(await errorOf(await lookup(null))).toEqual([401, "pairing_required"])
    expect(await errorOf(await lookup("ab".repeat(32)))).toEqual([401, "pairing_invalid"])
    expect(await errorOf(await lookup(token, DEV))).toEqual([401, "pairing_invalid"])
    expect(await errorOf(await lookup(token, HOSTED, "not-a-uuid"))).toEqual([400, "bad_request"])
  })

  it("lets a hosted browser disconnect only itself", async () => {
    const mine = await pair()
    const other = await pair(DEV)
    expect((await revoke(req("/api/pairing", { method: "DELETE" }))).status).toBe(401)

    const res = await revoke(req("/api/pairing", { method: "DELETE", headers: { "x-nightscreen-setup-token": mine } }))
    expect(await res.json()).toEqual({ revoked: 1 })
    expect(await errorOf(await lookup(mine))).toEqual([401, "pairing_revoked"])
    expect((await lookup(other, DEV)).status).toBe(200)

    vi.setSystemTime(Date.now() + 31 * 24 * 60 * 60_000)
    expect(await errorOf(await lookup(mine))).toEqual([401, "pairing_invalid"])
  })

  it("lets the local dashboard disconnect every browser", async () => {
    const mine = await pair()
    const other = await pair(DEV)
    const setup = pairingToken()
    await start()

    const res = await revoke(req("/api/pairing", { method: "DELETE", origin: LOCAL }))
    expect(await res.json()).toEqual({ revoked: 2 })
    expect(res.headers.get("access-control-allow-origin")).toBeNull()
    expect(await errorOf(await lookup(mine))).toEqual([401, "pairing_revoked"])
    expect(await errorOf(await lookup(other, DEV))).toEqual([401, "pairing_revoked"])
    expect(pairingToken()).not.toBe(setup)
    expect((await localState()).state).toBe("cancelled")
  })
})

describe("/api/pairing/pending", () => {
  it("counts paired browsers, and drops them when access is revoked", async () => {
    expect((await localState()).pairedBrowsers).toBe(0)
    await pair()
    expect(await localState()).toMatchObject({ state: "paired", pairedBrowsers: 1 })
    await revoke(req("/api/pairing", { method: "DELETE", origin: LOCAL }))
    expect((await localState()).pairedBrowsers).toBe(0)
  })

  const poll = (query: string, options: Options = {}) =>
    pending(req("/api/pairing/pending" + query, { origin: null, ...options }))

  it("answers at once without since, then holds until something changes", async () => {
    const first = await localState()
    expect(first).toEqual({ version: expect.any(String), state: "idle", pairedBrowsers: 0 })

    const held = poll(`?since=${first.version}`)
    await start()
    const woken = await (await held).json()
    expect(woken.state).toBe("pending")

    const next = poll(`?since=${woken.version}&wait=25`)
    await vi.advanceTimersByTimeAsync(25_000)
    expect((await (await next).json()).version).toBe(woken.version)
  })

  it("times out with the current state", async () => {
    const { version: since } = await localState()
    const held = poll(`?since=${since}&wait=2`)
    await vi.advanceTimersByTimeAsync(2000)
    expect(await (await held).json()).toEqual({ version: since, state: "idle", pairedBrowsers: 0 })
  })

  it("wakes with a new version when the code expires", async () => {
    await start()
    const { version: since } = await localState()
    await vi.advanceTimersByTimeAsync(100_000)
    const held = poll(`?since=${since}`)
    await vi.advanceTimersByTimeAsync(20_000)
    const after = await (await held).json()
    expect(after.state).toBe("expired")
    expect(after.version).not.toBe(since)
    expect(after.code).toBeUndefined()
  })

  it("lets go when the client disconnects", async () => {
    const { version: since } = await localState()
    const client = new AbortController()
    const held = poll(`?since=${since}`, { signal: client.signal })
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(1)
    client.abort()
    expect((await held).status).toBe(200)
    expect(vi.getTimerCount()).toBe(0)
  })

  it("answers held polls when the server is told to stop", async () => {
    // Keep the test runner's own handlers from seeing the fake signal.
    const g = globalThis as { __nightscreenPairing?: unknown }
    delete g.__nightscreenPairing
    const others = process.listeners("SIGTERM")
    others.forEach((listener) => process.removeListener("SIGTERM", listener))
    try {
      const { version: since } = await localState()
      expect(process.listenerCount("SIGTERM")).toBe(1)
      const held = [poll(`?since=${since}`), poll(`?since=${since}`)]
      await vi.advanceTimersByTimeAsync(0)
      process.emit("SIGTERM")
      for (const res of await Promise.all(held)) {
        expect(res.headers.get("connection")).toBe("close")
        expect((await res.json()).state).toBe("idle")
      }
      expect((await (await poll(`?since=${since}`)).json()).version).toBe(since)
    } finally {
      others.forEach((listener) => process.on("SIGTERM", listener))
    }
  })

  it("rejects an invalid wait", async () => {
    for (const wait of ["", "-1", "26", "soon"]) {
      expect(await errorOf(await poll("?wait=" + wait)), wait).toEqual([400, "bad_request"])
    }
  })

  it("cancels the pending code", async () => {
    const attempt = await begin()
    const res = await cancel(req("/api/pairing/pending", { method: "DELETE", origin: LOCAL }))
    expect((await res.json()).state).toBe("cancelled")
    expect(await errorOf(await confirm(attempt))).toEqual([410, "code_expired"])
    const again = await cancel(req("/api/pairing/pending", { method: "DELETE", origin: LOCAL }))
    expect((await again.json()).state).toBe("cancelled")
  })

  it("is only for this computer, with no CORS", async () => {
    await start()
    const callers: Options[] = [
      { origin: HOSTED },
      { origin: "https://evil.example" },
      { origin: "null" },
      { headers: { "sec-fetch-site": "cross-site" } },
      { headers: { "sec-fetch-site": "same-site" } },
    ]
    for (const options of callers) {
      for (const res of [
        await poll("", options),
        await cancel(req("/api/pairing/pending", { method: "DELETE", origin: null, ...options })),
        await setupToken(req("/api/setup/token", { origin: null, ...options })),
      ]) {
        expect(res.headers.get("access-control-allow-origin")).toBeNull()
        expect(await errorOf(res)).toEqual([403, "same_origin_only"])
      }
    }
    expect(await errorOf(await poll("", { headers: { host: "tv.local:3847" } }))).toEqual([403, "localhost_only"])
    expect((await localState()).state).toBe("pending")
  })
})
