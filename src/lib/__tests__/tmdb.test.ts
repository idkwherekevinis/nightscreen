import { afterEach, expect, it, vi } from "vitest"
import worker from "../../../hosted/worker.js"
import { searchTmdb, tmdbUpcoming } from "../tmdb"

const origin = "https://nightscreen.wherekevin.is/tmdb"
const api = "https://api.themoviedb.org/3"

afterEach(() => { vi.unstubAllGlobals() })

function hosted(key: string) {
  const responses = new Map<string, Response>()
  vi.stubGlobal("caches", {
    default: {
      match: async (url: string) => responses.get(url)?.clone(),
      put: async (url: string, response: Response) => responses.set(url, response),
    },
  })
  return (path: string) => worker.fetch(new Request(`${origin}/${path}`), { TMDB_API_KEY: key }, { waitUntil: vi.fn() })
}

it("serves only season starts and confirmed finales, caching the public response for a day", async () => {
  const get = hosted("secret-token")
  const fetch = vi.fn(async (url: URL, init: RequestInit) => {
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer secret-token")
    switch (url.href) {
      case `${api}/find/tt123?external_source=imdb_id`:
        return Response.json({ tv_results: [{ id: 42 }] })
      case `${api}/tv/42`:
        return Response.json({
          seasons: [
            { season_number: 0, air_date: "2030-02-01" },
            { season_number: 1, air_date: "2030-02-03" },
            { season_number: 2, air_date: "2031-03" },
            { season_number: 3, air_date: "2032" },
            { season_number: 4, air_date: null },
            { season_number: 5, air_date: "2033-02-30" },
          ],
          next_episode_to_air: { season_number: 1, episode_type: "standard", air_date: "2030-02-10" },
          overview: "secret-token",
        })
      case `${api}/tv/42/season/1`:
        return Response.json({ episodes: [
          { season_number: 1, episode_type: "standard", air_date: "2030-02-10" },
          { season_number: 1, episode_type: "finale", air_date: "2030-02-17" },
        ] })
      default: throw new Error("Unexpected URL")
    }
  })
  vi.stubGlobal("fetch", fetch)
  const response = await get("upcoming?imdb=tt123")
  const dates = [
    { season: 1, date: "2030-02-03", precision: "day" },
    { season: 2, date: "2031-03", precision: "month" },
    { season: 3, date: "2032", precision: "year" },
    { season: 1, date: "2030-02-17", precision: "day", finale: true },
  ]
  expect(await response.json()).toEqual(dates)
  expect(response.headers.get("cache-control")).toBe("public, max-age=86400")
  expect(await (await get("upcoming?imdb=tt123")).json()).toEqual(dates)
  expect(fetch).toHaveBeenCalledTimes(3)
})

it("uses the Worker v3 key only upstream and retries errors without exposing them", async () => {
  const key = "a".repeat(32)
  const get = hosted(key)
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(key, { status: 401 }))
    .mockResolvedValueOnce(Response.json({ seasons: [] }))
  vi.stubGlobal("fetch", fetch)
  expect((await get("upcoming?imdb=bad")).status).toBe(400)
  const error = await get("upcoming?imdb=tmdb:42")
  expect(error.status).toBe(502)
  expect(await error.text()).not.toContain(key)
  expect(await (await get("upcoming?imdb=tmdb:42")).json()).toEqual([])
  expect(fetch.mock.calls[0][0].href).toBe(`${api}/tv/42?api_key=${key}`)
  expect(fetch).toHaveBeenCalledTimes(2)
})

it("uses hosted lookup without a key and sends a personal token only to TMDB", async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(Response.json({
      seasons: [],
      next_episode_to_air: { episode_type: "finale", season_number: 2, air_date: "2031-02-12" },
    }))
  vi.stubGlobal("fetch", fetch)
  expect(await tmdbUpcoming("tt123")).toEqual([])
  expect(fetch.mock.calls[0][0]).toBe(`${origin}/upcoming?imdb=tt123`)
  expect(await tmdbUpcoming("tmdb:42", "personal")).toEqual([
    { season: 2, date: "2031-02-12", precision: "day", finale: true },
  ])
  expect(fetch.mock.calls[1][0].href).toBe(`${api}/tv/42`)
  expect(fetch.mock.calls[1][1].headers.get("authorization")).toBe("Bearer personal")
})

it("sends a personal v3 key as api_key for upcoming and search", async () => {
  const key = "c".repeat(32)
  const fetch = vi.fn(async (url: URL, init: RequestInit) => {
    expect(url.searchParams.get("api_key")).toBe(key)
    expect(new Headers(init.headers).get("authorization")).toBeNull()
    if (url.pathname === "/3/tv/42") {
      return Response.json({
        seasons: [],
        next_episode_to_air: { episode_type: "finale", season_number: 2, air_date: "2031-02-12" },
      })
    }
    if (url.pathname === "/3/search/tv") {
      return Response.json({ results: [{ id: 42, name: "A & B", first_air_date: "2027-03-12", poster_path: "/a.jpg" }] })
    }
    throw new Error("Unexpected URL")
  })
  vi.stubGlobal("fetch", fetch)
  expect(await tmdbUpcoming("tmdb:42", key)).toEqual([
    { season: 2, date: "2031-02-12", precision: "day", finale: true },
  ])
  expect(await searchTmdb("A & B", key)).toEqual([
    { catalogId: "tmdb:42", title: "A & B", year: 2027, poster: "https://image.tmdb.org/t/p/w185/a.jpg" },
  ])
})

it("sends a personal v4 token as Bearer for search", async () => {
  const fetch = vi.fn(async (url: URL, init: RequestInit) => {
    expect(url.searchParams.get("api_key")).toBeNull()
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer personal")
    return Response.json({ results: [] })
  })
  vi.stubGlobal("fetch", fetch)
  expect(await searchTmdb("A & B", "personal")).toEqual([])
})

it("returns the same catalog matches for direct and hosted searches", async () => {
  const get = hosted("worker-token")
  vi.stubGlobal("fetch", async (url: URL | string) => {
    if (typeof url === "string") return get(url.slice(origin.length + 1))
    expect(url.pathname).toBe("/3/search/tv")
    expect(url.searchParams.get("query")).toBe("A & B")
    return Response.json({ results: [{ id: 42, name: "A & B", first_air_date: "2027-03-12", poster_path: "/a.jpg" }] })
  })
  const matches = [{ catalogId: "tmdb:42", title: "A & B", year: 2027, poster: "https://image.tmdb.org/t/p/w185/a.jpg" }]
  expect(await searchTmdb("A & B")).toEqual(matches)
  expect(await searchTmdb("A & B", "personal")).toEqual(matches)
})
