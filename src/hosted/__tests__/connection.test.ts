import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { NOT_SENT, UNCONFIRMED } from "@/lib/api"
import { createConnection } from "../connection"
import { saveToken } from "../pairing-token"
import { VERSION, apiError, fakeBrowser, fakeFetch, refused } from "./browser"

const BASE = "http://localhost:3847"
const STATUS = { shows: [], remoteUrls: [], installDir: null }

/** A stand-in for Nightscreen whose answers each test can change. */
function nightscreen() {
  const server = {
    up: true,
    version: VERSION as object,
    versionStatus: 200,
    status: () => Response.json(STATUS),
    write: () => Response.json({ policy: {} }) as Response,
    update: () => Response.json({ state: "ok", log: "build ok" }) as Response | Promise<Response>,
    receipt: { state: "not_received" } as object,
  }
  const calls = fakeFetch(({ url, init }) => {
    if (!server.up || url.port !== "3847") return refused()
    if (url.pathname === "/api/version") return Response.json(server.version, { status: server.versionStatus })
    if (url.pathname === "/api/status") return server.status()
    if (url.pathname === "/api/setup/update") return server.update()
    if (url.pathname.startsWith("/api/requests/")) return Response.json(server.receipt)
    if (init.method) return server.write()
    return apiError(404, "not_found")
  })
  return { server, calls }
}

const settle = () => vi.advanceTimersByTimeAsync(0)
const put = { method: "PUT", body: '{"bingeCount":5}' }

let browser: ReturnType<typeof fakeBrowser>
beforeEach(() => {
  vi.useFakeTimers()
  browser = fakeBrowser()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function opened() {
  const { server, calls } = nightscreen()
  saveToken(BASE, "token")
  const connection = createConnection({ phone: false })
  connection.start()
  await settle()
  expect(connection.store.get().view).toBe("dashboard")
  calls.length = 0
  return { server, calls, connection }
}

it("sends nothing from a phone", async () => {
  const { calls } = nightscreen()
  const connection = createConnection({ phone: true })
  connection.start()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(connection.store.get().view).toBe("phone")
  expect(calls).toHaveLength(0)
})

describe("local network permission", () => {
  it("shows the install guide when the permission query is unsupported", async () => {
    const { server } = nightscreen()
    server.up = false
    const connection = createConnection({ phone: false })
    connection.start()
    await settle()
    expect(connection.store.get().view).toBe("offline")
  })

  it("shows the install guide when access is granted and nothing answers", async () => {
    browser = fakeBrowser("granted")
    const { server } = nightscreen()
    server.up = false
    const connection = createConnection({ phone: false })
    connection.start()
    await settle()
    expect(connection.store.get().view).toBe("offline")
  })

  it("asks to allow access while the prompt is pending, and keeps looking", async () => {
    browser = fakeBrowser("prompt")
    const { server } = nightscreen()
    server.up = false
    const connection = createConnection({ phone: false })
    connection.start()
    await settle()
    expect(connection.store.get()).toMatchObject({ view: "prompt", prompting: true })
    server.up = true
    browser.permission!.state = "granted"
    await vi.advanceTimersByTimeAsync(3000)
    expect(connection.store.get().view).toBe("pair")
  })

  it("moves on when the visitor allows access", async () => {
    browser = fakeBrowser("prompt")
    const { server } = nightscreen()
    server.up = false
    const connection = createConnection({ phone: false })
    connection.start()
    await settle()
    expect(connection.store.get().view).toBe("prompt")
    server.up = true
    browser.permission!.state = "granted"
    browser.permission!.dispatchEvent(new Event("change"))
    await settle()
    expect(connection.store.get().view).toBe("pair")
  })

  it("says the browser is blocking when access is denied", async () => {
    browser = fakeBrowser("denied")
    const { server, calls } = nightscreen()
    server.up = false
    const connection = createConnection({ phone: false })
    connection.start()
    await settle()
    expect(connection.store.get().view).toBe("denied")
    expect(calls).toHaveLength(0)
  })

  it("looks again when a denied permission is later allowed", async () => {
    browser = fakeBrowser("denied")
    const { server } = nightscreen()
    const connection = createConnection({ phone: false })
    connection.start()
    await settle()
    expect(connection.store.get().view).toBe("denied")
    browser.permission!.state = "granted"
    browser.permission!.dispatchEvent(new Event("change"))
    await settle()
    expect(connection.store.get().view).toBe("pair")
    expect(server.up).toBe(true)
  })
})

it("keeps checking from the install screen and moves on by itself", async () => {
  const { server } = nightscreen()
  server.up = false
  const connection = createConnection({ phone: false })
  connection.start()
  await settle()
  expect(connection.store.get().view).toBe("offline")
  server.up = true
  await vi.advanceTimersByTimeAsync(3000)
  expect(connection.store.get().view).toBe("pair")
})

it("doesn't check while the tab is hidden, and does as soon as it shows", async () => {
  const { server, calls } = nightscreen()
  server.up = false
  const connection = createConnection({ phone: false })
  connection.start()
  await settle()
  browser.document.hidden = true
  browser.document.dispatchEvent(new Event("visibilitychange"))
  calls.length = 0
  await vi.advanceTimersByTimeAsync(60_000)
  expect(calls).toHaveLength(0)
  browser.document.hidden = false
  browser.document.dispatchEvent(new Event("visibilitychange"))
  await settle()
  expect(calls.length).toBeGreaterThan(0)
})

it("never sends the token to a port that didn't issue it", async () => {
  saveToken(BASE, "token")
  const calls = fakeFetch(({ url }) => (url.port === "3850" ? Response.json(VERSION) : refused()))
  const connection = createConnection({ phone: false })
  connection.start()
  await settle()
  expect(connection.store.get()).toMatchObject({ view: "pair", found: { base: "http://127.0.0.1:3850" } })
  expect(calls.some((call) => call.headers.has("X-Nightscreen-Setup-Token"))).toBe(false)
})

describe("with the dashboard open", () => {
  it("leaves the dashboard alone through a blip", async () => {
    const { server, connection } = await opened()
    const { epoch } = connection.store.get()
    server.up = false
    await expect(connection.transport("/api/status")).rejects.toThrow()
    await expect(connection.transport("/api/status")).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(4000)
    server.up = true
    await vi.advanceTimersByTimeAsync(20_000)
    expect(connection.store.get()).toMatchObject({ view: "dashboard", link: "ok", epoch })
  })

  it("doesn't count a request its caller gave up on", async () => {
    const { server, calls, connection } = await opened()
    server.up = false
    const controller = new AbortController()
    controller.abort()
    await expect(connection.transport("/api/status", { signal: controller.signal })).rejects.toThrow()
    calls.length = 0
    await vi.advanceTimersByTimeAsync(2000)
    expect(calls).toHaveLength(0)
  })

  it("waits out a disconnect with the pairing kept, then returns by itself", async () => {
    const { server, calls, connection } = await opened()
    const { epoch } = connection.store.get()
    server.up = false
    await vi.advanceTimersByTimeAsync(60_000)
    expect(connection.store.get()).toMatchObject({ view: "disconnected", link: "ok", byUser: false })
    expect(localStorage.getItem("nightscreen.hosted-pairing-token")).toBe("token")
    expect(calls.every((call) => call.url === `${BASE}/api/version`)).toBe(true)
    expect(calls.every((call) => call.headers.get("X-Nightscreen-Setup-Token") === "token")).toBe(true)

    server.up = true
    await vi.advanceTimersByTimeAsync(10_000)
    expect(connection.store.get()).toMatchObject({ view: "dashboard", link: "ok" })
    expect(connection.store.get().epoch).toBeGreaterThan(epoch)
    expect(calls.some((call) => /\/api\/(pairing|health)/.test(call.url))).toBe(false)
  })

  it.each(["focus", "online"])("tries again at once on %s", async (event) => {
    const { server, connection } = await opened()
    server.up = false
    await vi.advanceTimersByTimeAsync(60_000)
    server.up = true
    browser.window.dispatchEvent(new Event(event))
    await settle()
    expect(connection.store.get().view).toBe("dashboard")
  })

  it.each([401, 403])("asks to connect again when the version check says %i", async (status) => {
    const { server, connection } = await opened()
    server.versionStatus = status
    await vi.advanceTimersByTimeAsync(5000)
    expect(connection.store.get()).toMatchObject({ view: "pair-again", byUser: false })
    expect(localStorage.getItem("nightscreen.hosted-pairing-token")).toBeNull()
  })

  it("asks to connect again when the pairing was revoked while away", async () => {
    const { server, connection } = await opened()
    server.up = false
    await vi.advanceTimersByTimeAsync(60_000)
    server.status = () => apiError(401, "pairing_revoked")
    server.up = true
    await vi.advanceTimersByTimeAsync(10_000)
    expect(connection.store.get().view).toBe("pair-again")
    expect(localStorage.getItem("nightscreen.hosted-pairing-token")).toBeNull()
  })

  it("keeps waiting until the status can be read", async () => {
    const { server, connection } = await opened()
    server.up = false
    await vi.advanceTimersByTimeAsync(60_000)
    server.status = refused
    server.up = true
    await vi.advanceTimersByTimeAsync(30_000)
    expect(connection.store.get().view).toBe("disconnected")
    server.status = () => Response.json(STATUS)
    await vi.advanceTimersByTimeAsync(5000)
    expect(connection.store.get()).toMatchObject({ view: "dashboard", link: "ok" })
  })

  it("gives every write its own key", async () => {
    const { calls, connection } = await opened()
    await connection.transport("/api/policy", put)
    await connection.transport("/api/policy", put)
    const keys = calls.map((call) => call.headers.get("Idempotency-Key"))
    expect(keys.every(Boolean)).toBe(true)
    expect(new Set(keys).size).toBe(2)
    expect(connection.writes.store.get()).toEqual([])
  })

  it("asks what became of an unanswered write instead of sending it again", async () => {
    const { server, calls, connection } = await opened()
    server.write = refused
    await expect(connection.transport("/api/policy", put)).rejects.toThrow(UNCONFIRMED)
    expect(connection.writes.store.get()).toMatchObject([{ label: "Settings", state: "unconfirmed" }])

    server.receipt = { state: "completed", status: 200, body: {} }
    const [{ key }] = connection.writes.store.get()
    await vi.advanceTimersByTimeAsync(2000)
    expect(connection.writes.store.get()).toMatchObject([{ key, state: "saved" }])
    expect(calls.filter((call) => call.method === "PUT")).toHaveLength(1)
    expect(calls.some((call) => call.url === `${BASE}/api/requests/${key}`)).toBe(true)
  })

  it("treats a write the server is still running as unconfirmed", async () => {
    const { server, connection } = await opened()
    server.write = () => apiError(409, "request_in_progress")
    await expect(connection.transport("/api/tv", { method: "POST" })).rejects.toThrow(UNCONFIRMED)
    expect(connection.store.get().link).toBe("ok")
    expect(connection.writes.store.get()).toMatchObject([{ state: "unconfirmed" }])
  })

  it("holds writes back while disconnected", async () => {
    const { server, calls, connection } = await opened()
    server.up = false
    await vi.advanceTimersByTimeAsync(60_000)
    calls.length = 0
    await expect(connection.transport("/api/policy", put)).rejects.toThrow(NOT_SENT)
    expect(calls).toHaveLength(0)
  })

  it.each(["pairing_invalid", "pairing_revoked"])("asks to connect again on %s", async (code) => {
    const { server, connection } = await opened()
    server.status = () => apiError(401, code)
    await expect(connection.transport("/api/status")).rejects.toThrow()
    expect(connection.store.get().view).toBe("pair-again")
    expect(connection.store.get().initial).not.toBeNull()
    expect(localStorage.getItem("nightscreen.hosted-pairing-token")).toBeNull()
  })

  it("doesn't trust a receipt lookup made with another pairing", async () => {
    const { server, connection } = await opened()
    server.write = refused
    server.receipt = { state: "pending" }
    await expect(connection.transport("/api/tv", { method: "POST" })).rejects.toThrow(UNCONFIRMED)
    server.status = () => apiError(401, "pairing_revoked")
    await vi.advanceTimersByTimeAsync(2000)
    // The probe can't see a revoked token; the dashboard's next poll does.
    await expect(connection.transport("/api/status")).rejects.toThrow()
    expect(connection.store.get().view).toBe("pair-again")
    server.status = () => Response.json(STATUS)
    server.receipt = { state: "not_received" }
    await connection.paired("new token")
    expect(connection.store.get().view).toBe("dashboard")
    expect(connection.writes.store.get()).toMatchObject([{ state: "unknown" }])
  })

  it("stays on the pairing screen when an earlier write fails late", async () => {
    const { server, connection } = await opened()
    let fail = () => {}
    server.write = () => new Promise((_, no) => (fail = () => no(new TypeError("Failed to fetch")))) as never
    const write = connection.transport("/api/tv", { method: "POST" })
    write.catch(() => undefined)
    await settle()
    server.status = () => apiError(401, "pairing_revoked")
    await expect(connection.transport("/api/status")).rejects.toThrow()
    fail()
    await expect(write).rejects.toThrow(UNCONFIRMED)
    expect(connection.store.get().view).toBe("pair-again")
  })

  it("asks to connect, not for a PIN, when the token is missing", async () => {
    const { server, connection } = await opened()
    server.status = () => apiError(401, "pairing_required")
    await expect(connection.transport("/api/status")).rejects.toThrow()
    expect(connection.store.get().view).toBe("pair")
  })

  it("keeps the dashboard and asks for a reload when the site is too old", async () => {
    const { server, connection } = await opened()
    server.version = { ...VERSION, apiVersion: 3, minApiVersion: 2 }
    server.status = () => apiError(426, "api_incompatible")
    await connection.transport("/api/status")
    await settle()
    expect(connection.store.get()).toMatchObject({ view: "dashboard", link: "outdated" })
  })
})

describe("hosted update", () => {
  it("keeps waiting past a minute while the rebuild is still going, then succeeds after the restart", async () => {
    const { server, connection } = await opened()
    let finish: (value: Response) => void = () => undefined
    server.update = () => new Promise((resolve) => {
      finish = resolve
    })
    let settled = false
    const done = connection.runUpdate().then((result) => {
      settled = true
      return result
    })
    await vi.advanceTimersByTimeAsync(70_000)
    expect(settled).toBe(false)
    finish(Response.json({ state: "ok", log: "build ok" }))
    await settle()
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(800)
    expect(settled).toBe(false)
    server.up = false
    await vi.advanceTimersByTimeAsync(1500)
    expect(settled).toBe(false)
    server.up = true
    await vi.advanceTimersByTimeAsync(4000)
    await expect(done).resolves.toMatchObject({ state: "ok" })
  })

  it("does not treat a dropped POST as success while the old copy is still up", async () => {
    const { server, connection } = await opened()
    server.update = () => Promise.reject(new TypeError("Failed to fetch"))
    let settled = false
    const done = connection.runUpdate().then((result) => {
      settled = true
      return result
    })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(settled).toBe(false)
    expect(server.up).toBe(true)
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    await expect(done).resolves.toMatchObject({ state: "error" })
  })

  it("keeps waiting when the update is already in progress", async () => {
    const { server, connection } = await opened()
    server.update = () => apiError(409, "request_in_progress")
    let settled = false
    const done = connection.runUpdate().then((result) => {
      settled = true
      return result
    })
    await settle()
    expect(settled).toBe(false)
    server.up = false
    await vi.advanceTimersByTimeAsync(2000)
    server.up = true
    server.status = () => Response.json({ ...STATUS, policy: { lineupHours: 4 } })
    await vi.advanceTimersByTimeAsync(4000)
    await expect(done).resolves.toMatchObject({ state: "ok" })
  })

  it("does not treat lineupHours as success when the copy already had lineup", async () => {
    const { server, connection } = await opened()
    server.status = () => Response.json({ ...STATUS, policy: { lineupHours: 4 } })
    server.update = () => Promise.reject(new TypeError("Failed to fetch"))
    let settled = false
    const done = connection.runUpdate().then((result) => {
      settled = true
      return result
    })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    await expect(done).resolves.toMatchObject({ state: "error" })
  })

  it("does not treat request_in_progress as success on a copy that already had lineup", async () => {
    const { server, connection } = await opened()
    server.status = () => Response.json({ ...STATUS, policy: { lineupHours: 4 } })
    server.update = () => apiError(409, "request_in_progress")
    let settled = false
    const done = connection.runUpdate().then((result) => {
      settled = true
      return result
    })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(settled).toBe(false)
    server.up = false
    await vi.advanceTimersByTimeAsync(2000)
    server.up = true
    await vi.advanceTimersByTimeAsync(4000)
    await expect(done).resolves.toMatchObject({ state: "ok" })
  })

  it("does not start a second update while one is already running", async () => {
    const { server, calls, connection } = await opened()
    server.update = () => new Promise(() => undefined)
    const first = connection.runUpdate()
    const second = connection.runUpdate()
    await settle()
    expect(calls.filter((call) => call.url.endsWith("/api/setup/update") && call.method === "POST")).toHaveLength(1)
    void first
    void second
  })

  it("shows a failure when the update itself fails", async () => {
    const { server, connection } = await opened()
    server.update = () => Response.json({ state: "error", log: "git pull failed" }, { status: 500 })
    const done = connection.runUpdate()
    await settle()
    await expect(done).resolves.toEqual({ state: "error", log: "git pull failed" })
  })

  it("shows a failure when the app never comes back", async () => {
    const { server, connection } = await opened()
    server.update = () => {
      server.up = false
      return Promise.reject(new TypeError("Failed to fetch"))
    }
    const done = connection.runUpdate()
    await vi.advanceTimersByTimeAsync(15 * 60_000 + 2000)
    await expect(done).resolves.toMatchObject({ state: "error" })
  })
})
