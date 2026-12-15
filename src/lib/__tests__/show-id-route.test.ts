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

describe("PATCH /api/shows/[id] per-show settings", () => {
  it("sets seasons, order and episodes in a row", async () => {
    const res = await patch("tt0000001", { fromSeason: 2, toSeason: 3, order: "inOrder", bingeCount: 5 })
    expect(res.status).toBe(200)
    expect(find("tt0000001")).toMatchObject({ fromSeason: 2, toSeason: 3, order: "inOrder", bingeCount: 5 })
    const body = await res.json()
    expect(body.shows[0]).toMatchObject({ order: "inOrder" })
  })

  it("swaps a season range for a list", async () => {
    await patch("tt0000001", { fromSeason: 2, toSeason: 3 })
    await patch("tt0000001", { seasons: [4, 1] })
    const show = find("tt0000001")!
    expect(show.seasons).toEqual([1, 4])
    expect(show).not.toHaveProperty("fromSeason")
    expect(show).not.toHaveProperty("toSeason")
  })

  it("clears settings with null so the show follows Behavior again", async () => {
    await patch("tt0000001", { order: "random", bingeCount: 2, seasons: [1] })
    await patch("tt0000001", { order: null, bingeCount: null, seasons: null })
    const show = find("tt0000001")!
    expect(show).not.toHaveProperty("order")
    expect(show).not.toHaveProperty("bingeCount")
    expect(show).not.toHaveProperty("seasons")
  })

  it("clears the never-pick list", async () => {
    memStore.shows[0]!.excludedEpisodes = ["tt0000001:1:1", "tt0000001:1:2"]
    await patch("tt0000001", { excludedEpisodes: [] })
    expect(find("tt0000001")).not.toHaveProperty("excludedEpisodes")
  })

  it.each([
    [{ order: "backwards" }],
    [{ bingeCount: 0 }],
    [{ bingeCount: "3" }],
    [{ seasons: [-1] }],
    [{ fromSeason: 3, toSeason: 1 }],
    [{ excludedEpisodes: [42] }],
  ])("refuses %j and changes nothing", async (body) => {
    const before = structuredClone(find("tt0000001"))
    const res = await patch("tt0000001", { enabled: false, ...body })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBeTruthy()
    expect(find("tt0000001")).toEqual(before)
  })

  it("shortens the binge under way when the playing show gets a smaller count", async () => {
    memStore.runtime.nowPlaying = {
      showId: "tt0000001",
      showName: "First",
      imdbId: "tt0000001",
      episodeId: "tt0000001:1:3",
      season: 1,
      episode: 3,
      episodeName: "Ep 3",
      label: "S1E3",
      deepLink: "x",
      startedAt: "2026-01-01T00:00:00.000Z",
      advanceAt: "2026-01-01T00:24:00.000Z",
    }
    memStore.runtime.bingeRemaining = 2
    await patch("tt0000001", { bingeCount: 1 })
    expect(memStore.runtime.bingeRemaining).toBe(0)
  })
})

describe("DELETE /api/shows/[id]", () => {
  it("removes the show, its progress and its play history", async () => {
    memStore.history = { tt0000001: { "tt0000001:1:1": 1 }, tt0000002: { "tt0000002:1:1": 2 } }
    const res = await del("tt0000001")
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.shows.map((s: AllowlistedShow) => s.id)).toEqual(["tt0000002"])
    expect(memStore.progress).not.toHaveProperty("tt0000001")
    expect(memStore.progress).toHaveProperty("tt0000002")
    expect(memStore.history).toEqual({ tt0000002: { "tt0000002:1:1": 2 } })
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
