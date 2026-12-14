import { beforeEach, describe, expect, it, vi } from "vitest"
import type { TopAnimeHit } from "@/lib/anilist"

const topAnime = vi.fn<(limit?: number) => Promise<TopAnimeHit[]>>()
vi.mock("@/lib/anilist", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/anilist")>()),
  getTopAnimeWorldwide: (limit?: number) => topAnime(limit),
}))

const { GET } = await import("@/app/api/top-anime/route")

const get = (query = "") => GET(new Request(`http://127.0.0.1:3847/api/top-anime${query}`))

const hit: TopAnimeHit = { anilistId: 16498, imdbId: "tt2560140", name: "Attack on Titan", kind: "series", score: 85 }

beforeEach(() => {
  topAnime.mockReset()
  topAnime.mockResolvedValue([hit])
})

describe("GET /api/top-anime", () => {
  it("returns the list", async () => {
    const res = await get()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ results: [hit] })
  })

  it("asks for 40 by default", async () => {
    await get()
    expect(topAnime).toHaveBeenCalledWith(40)
  })

  it("keeps the limit between 10 and 60", async () => {
    await get("?limit=3")
    expect(topAnime).toHaveBeenLastCalledWith(10)
    await get("?limit=5000")
    expect(topAnime).toHaveBeenLastCalledWith(60)
    await get("?limit=25")
    expect(topAnime).toHaveBeenLastCalledWith(25)
  })

  it("ignores a limit that isn't a number", async () => {
    await get("?limit=lots")
    expect(topAnime).toHaveBeenLastCalledWith(40)
  })

  it("reports an AniList failure as a bad gateway", async () => {
    topAnime.mockRejectedValue(new Error("AniList is down"))
    const res = await get()
    expect(res.status).toBe(502)
    expect((await res.json()).error).toBeTruthy()
  })
})
