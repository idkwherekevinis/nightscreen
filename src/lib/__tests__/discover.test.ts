import { beforeEach, describe, expect, it, vi } from "vitest"
import type { TopAnimeHit } from "@/lib/anilist"
import type { CinemetaSearchHit } from "@/lib/cinemeta"

const topAnime = vi.fn<(limit?: number) => Promise<TopAnimeHit[]>>()
const popular = vi.fn<(type: "series" | "movie", genre?: string) => Promise<CinemetaSearchHit[]>>()
vi.mock("@/lib/anilist", () => ({ getTopAnimeWorldwide: (limit?: number) => topAnime(limit) }))
vi.mock("@/lib/cinemeta", () => ({ popularCatalog: (type: "series" | "movie", genre?: string) => popular(type, genre) }))

const { discover } = await import("@/lib/discover")
const { GET } = await import("@/app/api/discover/route")

const anime: TopAnimeHit[] = [
  { anilistId: 1, imdbId: "tt-a1", name: "Frieren", kind: "series", year: 2023, score: 90, genres: ["Adventure", "Fantasy"] },
  { anilistId: 2, imdbId: "tt-a2", name: "Spirited Away", kind: "movie", year: 2001, score: 86, genres: ["Fantasy"] },
]
const shows: CinemetaSearchHit[] = [
  { id: "tt-s1", type: "series", name: "Breaking Bad", releaseInfo: "2008–2013", imdbRating: "9.5", genres: ["Crime", "Drama"] },
  { id: "tt-s2", type: "series", name: "Andor", releaseInfo: "2022–", imdbRating: "8.4", genres: ["Sci-Fi", "Drama"] },
]
const films: CinemetaSearchHit[] = [
  { id: "tt-m1", type: "movie", name: "Inception", releaseInfo: "2010", imdbRating: "8.8", genres: ["Sci-Fi", "Action"] },
  { id: "tt-m2", type: "movie", name: "Heat", releaseInfo: "1995", genres: ["Crime"] },
]

beforeEach(() => {
  topAnime.mockReset().mockResolvedValue(anime)
  popular.mockReset().mockImplementation(async (type) => (type === "series" ? shows : films))
})

const names = (hits: { name: string }[]) => hits.map((h) => h.name)

describe("discover", () => {
  it("returns shows, films and anime in popularity order, taking turns", async () => {
    const hits = await discover()
    expect(names(hits)).toEqual(["Frieren", "Breaking Bad", "Inception", "Spirited Away", "Andor", "Heat"])
    expect(hits.find((h) => h.name === "Inception")).toMatchObject({ type: "movie", year: 2010, score: 8.8 })
    expect(hits.find((h) => h.name === "Breaking Bad")).toMatchObject({ type: "series", year: 2008 })
    expect(hits.find((h) => h.name === "Spirited Away")?.type).toBe("movie")
  })

  it("filters by type", async () => {
    expect(names(await discover({ type: "movie" }))).toEqual(["Inception", "Heat"])
    expect(names(await discover({ type: "series" }))).toEqual(["Breaking Bad", "Andor"])
    expect(names(await discover({ type: "anime" }))).toEqual(["Frieren", "Spirited Away"])
    expect(topAnime).toHaveBeenCalledTimes(1)
  })

  it("filters by genre, case ignored, and asks Cinemeta for that genre", async () => {
    const hits = await discover({ genre: "sci-fi" })
    expect(names(hits)).toEqual(["Inception", "Andor"])
    expect(popular).toHaveBeenCalledWith("movie", "sci-fi")
    expect(names(await discover({ genre: "Fantasy" }))).toEqual(["Frieren", "Spirited Away"])
  })

  it("keeps popularity order by default and sorts newest first on request", async () => {
    expect(names(await discover({ type: "movie", sort: "popular" }))).toEqual(["Inception", "Heat"])
    expect(names(await discover({ sort: "year" }))).toEqual([
      "Frieren",
      "Andor",
      "Inception",
      "Breaking Bad",
      "Spirited Away",
      "Heat",
    ])
  })

  it("lists a title once and keeps working when one source is down", async () => {
    topAnime.mockRejectedValue(new Error("AniList is down"))
    popular.mockImplementation(async (type) => (type === "series" ? [...shows, shows[0]!] : films))
    expect(names(await discover())).toEqual(["Breaking Bad", "Inception", "Andor", "Heat"])
  })

  it("fails when every source is down", async () => {
    topAnime.mockRejectedValue(new Error("down"))
    popular.mockRejectedValue(new Error("down"))
    await expect(discover()).rejects.toThrow("down")
  })
})

describe("GET /api/discover", () => {
  const get = (query = "") => GET(new Request(`http://127.0.0.1:3847/api/discover${query}`))

  it("passes type, genre and sort through, and ignores values it doesn't know", async () => {
    const res = await get("?type=movie&genre=Crime&sort=year")
    expect((await res.json()).results.map((h: { name: string }) => h.name)).toEqual(["Heat"])
    const odd = await get("?type=tv&sort=random")
    expect((await odd.json()).results).toHaveLength(6)
  })

  it("reports a failure as a bad gateway", async () => {
    topAnime.mockRejectedValue(new Error("down"))
    popular.mockRejectedValue(new Error("down"))
    expect((await get()).status).toBe(502)
  })
})
