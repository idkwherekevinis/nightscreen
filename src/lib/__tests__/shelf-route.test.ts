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

const { GET, POST } = await import("@/app/api/shelf/route")

const HOST = "127.0.0.1:3847"

function post(body: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request(`http://${HOST}/api/shelf`, {
      method: "POST",
      headers: { "content-type": "application/json", host: HOST, ...headers },
      body: JSON.stringify(body),
    }),
  )
}

function show(imdbId: string, name: string, extra: Partial<AllowlistedShow> = {}): AllowlistedShow {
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
    ...extra,
  }
}

beforeEach(() => {
  memStore = structuredClone({
    ...DEFAULT_STORE,
    policy: { ...DEFAULT_POLICY },
    shows: [show("tt0000001", "Mine", { weight: 5 }), show("tt0000002", "Also mine")],
    progress: { tt0000001: "tt0000001:1:4", tt0000002: "tt0000002:1:1" },
  })
})

describe("GET /api/shelf", () => {
  it("restores upcoming matches by shelf identity without exporting the API token", async () => {
    memStore.policy.tmdbKey = "private"
    memStore.upcomingMatches = { tt0000001: "tmdb:312" }
    const file = await (await GET(new Request(`http://${HOST}/api/shelf`))).json()
    expect(JSON.stringify(file)).not.toContain("private")
    memStore.shows[0].id = "renamed"
    delete memStore.upcomingMatches
    await post({ shelf: file, mode: "merge" })
    expect(memStore.upcomingMatches).toEqual({ renamed: "tmdb:312" })
    await post({ shelf: file, mode: "replace" })
    expect(memStore.upcomingMatches).toEqual({ tt0000001: "tmdb:312" })
  })
  it("downloads the shelf as a file", async () => {
    const res = await GET(new Request("http://127.0.0.1:3847/api/shelf"))
    expect(res.status).toBe(200)
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="nightscreen-shelf-\d{4}-\d{2}-\d{2}\.json"$/)
    const body = await res.json()
    expect(body).toMatchObject({ format: "nightscreen-shelf", version: 1 })
    expect(body.shows.map((s: AllowlistedShow) => s.imdbId)).toEqual(["tt0000001", "tt0000002"])
  })

  it("round-trips through import", async () => {
    const file = await (await GET(new Request("http://127.0.0.1:3847/api/shelf"))).json()
    memStore.shows = []
    const res = await post({ shelf: file, mode: "merge" })
    expect(res.status).toBe(200)
    expect(memStore.shows.map((s) => s.imdbId)).toEqual(["tt0000001", "tt0000002"])
    expect(memStore.shows[0].weight).toBe(5)
  })
})

describe("POST /api/shelf", () => {
  it("merges by default: adds new shows and keeps existing ones as they are", async () => {
    const res = await post({
      shelf: { shows: [show("tt0000001", "Theirs", { weight: 1 }), show("tt0000003", "New")] },
    })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toMatchObject({ added: 1, skipped: 0, mode: "merge" })
    expect(memStore.shows.map((s) => s.imdbId)).toEqual(["tt0000001", "tt0000002", "tt0000003"])
    expect(memStore.shows[0]).toMatchObject({ name: "Mine", weight: 5 })
    expect(memStore.progress).toHaveProperty("tt0000002")
  })

  it("replaces the shelf and drops progress for shows that are gone", async () => {
    const res = await post({ shelf: { shows: [show("tt0000001", "Theirs"), show("tt0000003", "New")] }, mode: "replace" })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ added: 2, mode: "replace" })
    expect(memStore.shows.map((s) => s.name)).toEqual(["Theirs", "New"])
    expect(memStore.progress).toEqual({ tt0000001: "tt0000001:1:4" })
  })

  it("treats an unknown mode as merge", async () => {
    const res = await post({ shelf: { shows: [show("tt0000003", "New")] }, mode: "wipe" })
    expect((await res.json()).mode).toBe("merge")
    expect(memStore.shows).toHaveLength(3)
  })

  it("counts entries it can't use", async () => {
    const res = await post({
      shelf: { shows: [show("tt0000003", "New"), { name: "No id" }, { imdbId: "../x", name: "Bad" }, show("tt0000003", "Dupe")] },
    })
    expect(await res.json()).toMatchObject({ added: 1, skipped: 3 })
  })

  it("refuses something that isn't a shelf", async () => {
    for (const shelf of [undefined, null, "shows", 42, { shows: "nope" }]) {
      const res = await post({ shelf })
      expect(res.status).toBe(400)
    }
    expect(memStore.shows).toHaveLength(2)
  })

  it("refuses a shelf with no usable shows", async () => {
    const res = await post({ shelf: { shows: [{ name: "No id" }] }, mode: "replace" })
    expect(res.status).toBe(400)
    expect(memStore.shows).toHaveLength(2)
  })

  it("refuses a request from another site", async () => {
    const res = await post({ shelf: { shows: [] }, mode: "replace" }, { origin: "https://evil.example" })
    expect(res.status).toBe(403)
    expect(memStore.shows).toHaveLength(2)
  })
})

describe("channels in a shelf file", () => {
  it("are exported when there are any, and left out when there are none", async () => {
    expect(await (await GET(new Request("http://127.0.0.1:3847/api/shelf"))).json()).not.toHaveProperty("channels")
    memStore.channels = [{ id: "ch-comfy", name: "Comfy", showIds: ["tt0000001"], bingeCount: 2 }]
    const body = await (await GET(new Request("http://127.0.0.1:3847/api/shelf"))).json()
    expect(body.channels).toEqual(memStore.channels)
  })

  it("merge adds channels with free names and drops shows that aren't on the shelf", async () => {
    memStore.channels = [{ id: "ch-comfy", name: "Comfy", showIds: ["tt0000001"] }]
    const res = await post({
      shelf: {
        shows: [show("tt0000003", "New")],
        channels: [
          { id: "ch-comfy", name: "comfy", showIds: ["tt0000003"] },
          { id: "ch-x", name: "Action", showIds: ["tt0000003", "tt0000002", "tt0000999"], order: "random", bingeCount: "x" },
          "junk",
        ],
      },
    })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.channelsAdded).toBe(1)
    expect(memStore.channels).toEqual([
      { id: "ch-comfy", name: "Comfy", showIds: ["tt0000001"] },
      { id: "ch-x", name: "Action", showIds: ["tt0000003", "tt0000002"], order: "random" },
    ])
  })

  it("replace takes the file's channels, and keeps one's own (pruned) when the file has none", async () => {
    memStore.channels = [{ id: "ch-mine", name: "Mine", showIds: ["tt0000001", "tt0000002"] }]
    memStore.runtime.activeChannelId = "ch-mine"
    await post({ shelf: { shows: [show("tt0000002", "B")] }, mode: "replace" })
    expect(memStore.channels).toEqual([{ id: "ch-mine", name: "Mine", showIds: ["tt0000002"] }])
    expect(memStore.runtime.activeChannelId).toBe("ch-mine")

    await post({
      shelf: { shows: [show("tt0000002", "B")], channels: [{ id: "ch-new", name: "New", showIds: ["tt0000002"] }] },
      mode: "replace",
    })
    expect(memStore.channels).toEqual([{ id: "ch-new", name: "New", showIds: ["tt0000002"] }])
    // The channel that was on is gone: back to Everything.
    expect(memStore.runtime.activeChannelId).toBeNull()
  })
})
