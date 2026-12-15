import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { GET } = await import("@/app/api/search/route")

const get = (query: string) => GET(new Request(`http://127.0.0.1:3847/api/search${query}`))

type Catalog = Record<"series" | "movie", { status?: number; metas?: unknown[] }>
const requested: string[] = []

function stubCatalogs(catalogs: Catalog) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      requested.push(url)
      const type = url.includes("/catalog/movie/") ? "movie" : "series"
      const { status = 200, metas = [] } = catalogs[type]
      return new Response(JSON.stringify({ metas }), { status })
    }),
  )
}

const show = { id: "tt0903747", type: "series", name: "Breaking Bad", releaseInfo: "2008–2013" }
const film = { id: "tt0111161", type: "movie", name: "The Shawshank Redemption", releaseInfo: "1994" }

beforeEach(() => {
  requested.length = 0
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("GET /api/search", () => {
  it("finds shows and films, each with its type", async () => {
    stubCatalogs({ series: { metas: [show] }, movie: { metas: [film] } })
    const res = await get("?q=%20break%20")
    expect(res.status).toBe(200)
    const { results } = await res.json()
    expect(results.map((r: { name: string; type: string }) => [r.name, r.type])).toEqual([
      ["Breaking Bad", "series"],
      ["The Shawshank Redemption", "movie"],
    ])
    expect(requested.some((u) => u.includes("/catalog/series/top/search=break.json"))).toBe(true)
    expect(requested.some((u) => u.includes("/catalog/movie/top/search=break.json"))).toBe(true)
  })

  it("takes turns between shows and films", async () => {
    const second = { ...show, id: "tt2", name: "Second show" }
    stubCatalogs({ series: { metas: [show, second] }, movie: { metas: [film] } })
    const { results } = await (await get("?q=title")).json()
    expect(results.map((r: { id: string }) => r.id)).toEqual(["tt0903747", "tt0111161", "tt2"])
  })

  it("still answers when only one catalog does", async () => {
    stubCatalogs({ series: { status: 503 }, movie: { metas: [film] } })
    const res = await get("?q=shaw")
    expect(res.status).toBe(200)
    expect((await res.json()).results).toHaveLength(1)
  })

  it("doesn't search for less than two characters", async () => {
    stubCatalogs({ series: {}, movie: {} })
    for (const query of ["", "?q=", "?q=a", "?q=%20%20b%20"]) {
      const res = await get(query)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ results: [] })
    }
    expect(requested).toEqual([])
  })

  it("reports a failure of both catalogs as a bad gateway", async () => {
    stubCatalogs({ series: { status: 503 }, movie: { status: 503 } })
    const res = await get("?q=titan")
    expect(res.status).toBe(502)
    expect((await res.json()).error).toBeTruthy()
  })
})
