import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { CinemetaSearchHit } from "@/lib/cinemeta"

const search = vi.fn<(query: string) => Promise<CinemetaSearchHit[]>>()
vi.mock("@/lib/cinemeta", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/cinemeta")>()),
  searchSeries: (query: string) => search(query),
  searchCatalog: (_type: string, query: string) => search(query),
}))

const { GET } = await import("@/app/api/search/route")

const get = (query: string) => GET(new Request(`http://127.0.0.1:3847/api/search${query}`))

beforeEach(() => {
  search.mockReset()
  // Nothing in these tests may reach the real catalog.
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("no network in tests") }))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("GET /api/search", () => {
  it("returns catalog results", async () => {
    search.mockResolvedValue([{ id: "tt2560140", type: "series", name: "Attack on Titan" }])
    const res = await get("?q=%20titan%20")
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.results.map((r: CinemetaSearchHit) => r.name)).toContain("Attack on Titan")
    expect(search).toHaveBeenCalledWith("titan")
  })

  it("doesn't search for less than two characters", async () => {
    for (const query of ["", "?q=", "?q=a", "?q=%20%20b%20"]) {
      const res = await get(query)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ results: [] })
    }
    expect(search).not.toHaveBeenCalled()
  })

  it("reports a catalog failure as a bad gateway", async () => {
    search.mockRejectedValue(new Error("Cinemeta series search failed (503)"))
    const res = await get("?q=titan")
    expect(res.status).toBe(502)
    expect((await res.json()).error).toBeTruthy()
  })
})
