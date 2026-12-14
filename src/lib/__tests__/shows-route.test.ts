import { beforeEach, describe, expect, it, vi } from "vitest"
import type { CinemetaSeriesMeta } from "@/lib/cinemeta"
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

const series = new Map<string, CinemetaSeriesMeta>()
const movies = new Map<string, CinemetaSeriesMeta>()
vi.mock("@/lib/cinemeta", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/cinemeta")>()),
  getSeriesMeta: async (id: string) => {
    const meta = series.get(id)
    if (!meta) throw new Error("not a series")
    return meta
  },
  getMovieMeta: async (id: string) => {
    const meta = movies.get(id)
    if (!meta) throw new Error("Nothing found for that id")
    return meta
  },
}))

const { GET, POST } = await import("@/app/api/shows/route")

const HOST = "127.0.0.1:3847"

function post(body: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request(`http://${HOST}/api/shows`, {
      method: "POST",
      headers: { "content-type": "application/json", host: HOST, ...headers },
      body: JSON.stringify(body),
    }),
  )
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

beforeEach(() => {
  memStore = structuredClone({ ...DEFAULT_STORE, policy: { ...DEFAULT_POLICY }, shows: [show("tt0000001", "Old Show")] })
  series.clear()
  movies.clear()
  series.set("tt2560140", {
    id: "tt2560140",
    imdb_id: "tt2560140",
    name: "Attack on Titan",
    year: "2013–2023",
    runtime: "24 min",
    poster: "https://images.example/aot.jpg",
    videos: [
      { id: "tt2560140:1:1", season: 1, episode: 1 },
      { id: "tt2560140:1:2", season: 1, episode: 2 },
      { id: "tt2560140:0:1", season: 0, episode: 1 },
    ],
  })
  movies.set("tt5311514", { id: "tt5311514", imdb_id: "tt5311514", name: "Your Name.", runtime: "1h 46min" })
})

describe("GET /api/shows", () => {
  it("lists the shelf", async () => {
    const res = await GET()
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.shows.map((s: AllowlistedShow) => s.name)).toEqual(["Old Show"])
  })
})

describe("POST /api/shows", () => {
  it("adds a series to the top of the shelf", async () => {
    const res = await post({ imdbId: "tt2560140" })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.show).toMatchObject({
      imdbId: "tt2560140",
      kind: "series",
      name: "Attack on Titan",
      runtimeMinutes: 24,
      enabled: true,
      weight: 1,
    })
    // Specials (season 0) don't count.
    expect(body.show.episodeCount).toBe(2)
    expect(memStore.shows.map((s) => s.imdbId)).toEqual(["tt2560140", "tt0000001"])
  })

  it("falls back to the movie catalog", async () => {
    const res = await post({ imdbId: " tt5311514 " })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.show).toMatchObject({ imdbId: "tt5311514", kind: "movie", name: "Your Name.", episodeCount: 1 })
  })

  it("requires an id", async () => {
    for (const body of [{}, { imdbId: "" }, { imdbId: 42 }, null]) {
      const res = await post(body)
      expect(res.status).toBe(400)
    }
    expect(memStore.shows).toHaveLength(1)
  })

  it("refuses ids with unsafe characters", async () => {
    for (const imdbId of ["../etc/passwd", "tt1 OR 1=1", "a", "x".repeat(41)]) {
      const res = await post({ imdbId })
      expect(res.status).toBe(400)
    }
    expect(memStore.shows).toHaveLength(1)
  })

  it("refuses a show that's already on the shelf", async () => {
    expect((await post({ imdbId: "tt2560140" })).status).toBe(200)
    const again = await post({ imdbId: "tt2560140" })
    expect(again.status).toBe(400)
    expect((await again.json()).error).toMatch(/already on your shelf/)
    expect(memStore.shows.filter((s) => s.imdbId === "tt2560140")).toHaveLength(1)
  })

  it("reports an id that neither catalog knows", async () => {
    const res = await post({ imdbId: "tt9999999" })
    expect(res.status).toBe(400)
    expect(memStore.shows).toHaveLength(1)
  })

  it("refuses a request from another site", async () => {
    const res = await post({ imdbId: "tt2560140" }, { origin: "https://evil.example" })
    expect(res.status).toBe(403)
    expect(memStore.shows).toHaveLength(1)
  })

  it("refuses a form post", async () => {
    const res = await POST(
      new Request(`http://${HOST}/api/shows`, {
        method: "POST",
        headers: { "content-type": "text/plain", host: HOST },
        body: JSON.stringify({ imdbId: "tt2560140" }),
      }),
    )
    expect(res.status).toBe(415)
    expect(memStore.shows).toHaveLength(1)
  })
})
