import { beforeEach, describe, expect, it, vi } from "vitest"
import { DEFAULT_POLICY, DEFAULT_STORE, type AllowlistedShow, type AppStore } from "@/lib/types"

let memStore: AppStore
vi.mock("@/lib/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/store")>()),
  readStore: async () => structuredClone(memStore),
  updateStore: async (mutator: (s: AppStore) => AppStore | void) => {
    const current = structuredClone(memStore)
    memStore = structuredClone(mutator(current) ?? current)
    return structuredClone(memStore)
  },
}))
vi.mock("@/lib/log", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/log")>()),
  logEvent: () => undefined,
}))

const { PATCH, DELETE } = await import("@/app/api/shows/[id]/route")

const HOST = "127.0.0.1:3847"

function request(method: string, id: string, body?: unknown, headers: Record<string, string> = {}) {
  return new Request(`http://${HOST}/api/shows/${encodeURIComponent(id)}`, {
    method,
    headers: { "content-type": "application/json", host: HOST, ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

const params = (id: string) => ({ params: Promise.resolve({ id }) })

function patch(id: string, body: unknown, headers: Record<string, string> = {}) {
  return PATCH(request("PATCH", id, body, headers), params(id))
}

function del(id: string, headers: Record<string, string> = {}) {
  return DELETE(request("DELETE", id, undefined, headers), params(id))
}

function show(imdbId: string, name: string): AllowlistedShow {
  return {
    id: imdbId,
    imdbId,
    kind: "series",
    name,
    runtimeMinutes: 24,
    enabled: true,
    weight: 1,
    episodeCount: 12,
    addedAt: "2026-01-01T00:00:00.000Z",
  }
}

const find = (id: string) => memStore.shows.find((s) => s.id === id)

beforeEach(() => {
  memStore = structuredClone({
    ...DEFAULT_STORE,
    policy: { ...DEFAULT_POLICY },
    shows: [show("tt0000001", "First"), show("tt0000002", "Second")],
    progress: { tt0000001: "tt0000001:1:3", tt0000002: "tt0000002:2:1" },
  })
})

describe("PATCH /api/shows/[id]", () => {
  it("turns a show off and back on", async () => {
    const res = await patch("tt0000001", { enabled: false })
    expect(res.status).toBe(200)
    expect(find("tt0000001")?.enabled).toBe(false)
    await patch("tt0000001", { enabled: true })
    expect(find("tt0000001")?.enabled).toBe(true)
  })

  it("sets the weight and keeps it within 1 to 10", async () => {
    await patch("tt0000002", { weight: 4 })
    expect(find("tt0000002")?.weight).toBe(4)
    await patch("tt0000002", { weight: 50 })
    expect(find("tt0000002")?.weight).toBe(10)
  })

  it("ignores values of the wrong type", async () => {
    const res = await patch("tt0000001", { enabled: "no", weight: "9" })
    expect(res.status).toBe(200)
    expect(find("tt0000001")).toMatchObject({ enabled: true, weight: 1 })
  })

  it("ignores a weight below 1", async () => {
    await patch("tt0000001", { weight: 0 })
    await patch("tt0000001", { weight: -3 })
    expect(find("tt0000001")?.weight).toBe(1)
  })

  it("says when the show isn't on the shelf", async () => {
    const res = await patch("tt7777777", { enabled: false })
    expect(res.status).toBe(404)
  })

  it("refuses a request from another site", async () => {
    const res = await patch("tt0000001", { enabled: false }, { origin: "https://evil.example" })
    expect(res.status).toBe(403)
    expect(find("tt0000001")?.enabled).toBe(true)
  })
})

describe("DELETE /api/shows/[id]", () => {
  it("removes the show and its progress", async () => {
    const res = await del("tt0000001")
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.shows.map((s: AllowlistedShow) => s.id)).toEqual(["tt0000002"])
    expect(memStore.progress).not.toHaveProperty("tt0000001")
    expect(memStore.progress).toHaveProperty("tt0000002")
  })

  it("says when the show isn't on the shelf", async () => {
    const res = await del("tt7777777")
    expect(res.status).toBe(404)
    expect(memStore.shows).toHaveLength(2)
  })

  it("refuses a request from another site", async () => {
    const res = await del("tt0000001", { "sec-fetch-site": "cross-site" })
    expect(res.status).toBe(403)
    expect(memStore.shows).toHaveLength(2)
  })
})
