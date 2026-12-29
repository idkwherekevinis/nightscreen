import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { DEFAULT_STORE, type AppStore } from "@/lib/types"
import { GET } from "@/app/api/upcoming/route"
import { GET as search } from "@/app/api/upcoming/match/route"
import { PUT } from "@/app/api/upcoming/match/[showId]/route"
import { getUpcoming } from "@/lib/upcoming"

let store: AppStore
let dir: string
vi.mock("@/lib/store", () => ({
  readStore: async () => structuredClone(store),
  updateStore: async (mutate: (s: AppStore) => void) => {
    mutate(store)
    return structuredClone(store)
  },
}))
const { lookupAnimeIds, tmdbUpcoming, searchTmdb } = vi.hoisted(() => ({
  lookupAnimeIds: vi.fn(), tmdbUpcoming: vi.fn(), searchTmdb: vi.fn(),
}))
vi.mock("@/lib/anime-ids", () => ({ lookupAnimeIds }))
vi.mock("@/lib/tmdb", () => ({ tmdbUpcoming, searchTmdb }))
const base = "http://localhost:3847/api/upcoming"
const show = {
  id: "shelf-1", imdbId: "tt1234567", name: "First", enabled: false,
  runtimeMinutes: 24, weight: 1, episodeCount: 10, addedAt: "2026-01-01",
}

function save(catalogId: unknown, id = show.id, origin = "http://localhost:3847") {
  return PUT(new Request(`${base}/match/${id}`, {
    method: "PUT", headers: { origin, host: "localhost:3847", "content-type": "application/json" },
    body: JSON.stringify({ catalogId }),
  }), { params: Promise.resolve({ showId: id }) })
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "upcoming-"))
  vi.stubEnv("NIGHTSCREEN_DATA_DIR", dir)
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date(2026, 11, 29, 23, 45))
  store = structuredClone({ ...DEFAULT_STORE, shows: [show] })
  vi.resetAllMocks()
  lookupAnimeIds.mockResolvedValue(null)
  tmdbUpcoming.mockResolvedValue([{ season: 3, date: "2027", precision: "year" }])
})

afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  await fs.rm(dir, { recursive: true, force: true })
})

it("follows only anime sequels across movies, stops cycles and keeps rough release dates rough", async () => {
  lookupAnimeIds.mockResolvedValue({ anilistId: 1 })
  function item(id: number, startDate: object, next: number, format = "TV") {
    return {
      id, format, title: { romaji: "Name" }, startDate,
      endDate: id === 1 ? { year: 2026, month: 12, day: 31 } : {},
      relations: { edges: [
        { relationType: "SEQUEL", node: { id: next, type: "ANIME" } },
        { relationType: "SIDE_STORY", node: { id: 99, type: "ANIME" } },
      ] },
    }
  }
  const entries = [
    item(1, { year: 2026, month: 12, day: 28 }, 2),
    item(2, { year: 2027 }, 3, "MOVIE"),
    item(3, { year: 2027, month: 3 }, 4),
    item(4, { year: 2028 }, 1),
    item(99, { year: 2029 }, 1),
  ]
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const { variables } = JSON.parse(String(init.body))
    const media = entries.filter(entry => variables.ids.includes(entry.id))
    return Response.json({ data: { Page: { media } } })
  })
  const { events } = await getUpcoming()
  expect(events).toMatchObject([
    { season: 1, date: "2026-12-31", precision: "day", finale: true, catalogId: "anilist:1" },
    { season: 2, date: "2027-03", precision: "month" },
    { season: 3, date: "2028", precision: "year" },
  ])
  expect(tmdbUpcoming).not.toHaveBeenCalled()
})

it("orders this month from local today, then later days, months and years", async () => {
  tmdbUpcoming.mockResolvedValue([
    { date: "2026", precision: "year" }, { date: "2025", precision: "year" },
    { date: "2027-01-01", precision: "day" }, { date: "2026-12-31", precision: "day" },
    { date: "2026-12-28", precision: "day" }, { date: "2026-12-29", precision: "day" },
    { date: "2027-03", precision: "month" }, { date: "2026-12", precision: "month" },
    { date: "2026-11", precision: "month" },
  ].map(date => ({ ...date, season: 1 })))
  expect((await getUpcoming()).events.map(e => e.date)).toEqual([
    "2026-12-29", "2026-12-31", "2027-01-01", "2026-12", "2027-03", "2026",
  ])
})

it("coalesces callers, reuses disk on restart, and drops removed titles", async () => {
  const [one, two] = await Promise.all([getUpcoming(), getUpcoming()])
  expect(one).toEqual(two)
  expect(one.events).toMatchObject([{ showId: show.id, title: show.name, matchOverridden: false }])
  vi.resetModules()
  expect(await (await import("@/lib/upcoming")).getUpcoming()).toEqual(one)
  expect(tmdbUpcoming).toHaveBeenCalledTimes(1)
  store.shows = []
  expect((await getUpcoming()).events).toEqual([])
})

it("returns 502 without data and serves only still-future dates from a failed daily refresh", async () => {
  tmdbUpcoming.mockRejectedValueOnce(new Error("offline"))
  const res = await GET(new Request(base))
  expect(res.status).toBe(502)
  expect(await res.json()).toEqual({ error: "upcoming_unavailable" })
  tmdbUpcoming.mockResolvedValueOnce([
    { season: 1, date: "2026-12-29", precision: "day" },
    { season: 2, date: "2027", precision: "year" },
  ])
  const first = await getUpcoming()
  vi.setSystemTime(new Date(2026, 11, 30))
  tmdbUpcoming.mockRejectedValueOnce(new Error("offline"))
  expect(await getUpcoming()).toEqual({ ...first, stale: true, events: [first.events[1]] })
  expect((await getUpcoming()).stale).toBe(false)
})

it("persists the corrected match through refresh and restores automatic matching without editing the shelf", async () => {
  await getUpcoming()
  expect(await (await save("tmdb:42")).json()).toEqual({ showId: show.id, catalogId: "tmdb:42" })
  expect((await getUpcoming()).events).toMatchObject([{ matchOverridden: true, catalogId: "tmdb:42" }])
  vi.setSystemTime(new Date(2026, 11, 30))
  await getUpcoming()
  expect(tmdbUpcoming).toHaveBeenLastCalledWith("tmdb:42", undefined)
  await save(null)
  expect((await getUpcoming()).events).toMatchObject([{ matchOverridden: false }])
  expect(tmdbUpcoming).toHaveBeenLastCalledWith(show.imdbId, undefined)
  expect(store.shows).toEqual([show])
})

it("does not reuse an in-flight automatic result after an override", async () => {
  let finish!: () => void
  const held = new Promise<void>(resolve => { finish = resolve })
  let started!: () => void
  const fetching = new Promise<void>(resolve => { started = resolve })
  tmdbUpcoming.mockImplementationOnce(async () => {
    started()
    await held
    return []
  })
  const automatic = getUpcoming()
  await fetching
  await save("tmdb:64")
  const corrected = getUpcoming()
  finish()
  expect((await automatic).events).toEqual([])
  expect((await corrected).events).toMatchObject([{ catalogId: "tmdb:64", matchOverridden: true }])
})

it("keeps independent results on partial failure and retries only the failed catalog", async () => {
  store.shows.push({ ...show, id: "shelf-2", imdbId: "tt2345678" })
  await save("anilist:42")
  vi.stubGlobal("fetch", async () => Response.error())
  const response = await getUpcoming()
  expect(response.stale).toBe(true)
  expect(response.events).toMatchObject([{ showId: "shelf-2" }])
  vi.stubGlobal("fetch", async () => Response.json({ data: { Page: { media: [] } } }))
  expect((await getUpcoming()).stale).toBe(false)
  expect(tmdbUpcoming).toHaveBeenCalledTimes(1)
})

it("rejects cross-site, malformed and missing-title saves", async () => {
  expect((await save("anilist:1", show.id, "https://elsewhere.invalid")).status).toBe(403)
  expect((await save("tmdb:1/extra")).status).toBe(400)
  expect((await save(undefined)).status).toBe(400)
  expect((await save("anilist:1", "absent")).status).toBe(404)
  expect(store.upcomingMatches).toBeUndefined()
})

it("searches both catalogs and keeps results when one is unavailable", async () => {
  const anime = { id: 3, title: { english: "First" }, startDate: { year: 2022 }, coverImage: { large: "poster" } }
  const tv = { catalogId: "tmdb:23", title: "First", year: 2020, poster: null }
  searchTmdb.mockResolvedValue([tv])
  vi.stubGlobal("fetch", async () => Response.json({ data: { Page: { media: [anime] } } }))
  const url = `${base}/match?q=First`
  expect(await (await search(new Request(url))).json()).toEqual({ results: [
    { catalogId: "anilist:3", title: "First", year: 2022, poster: "poster" }, tv,
  ] })
  vi.stubGlobal("fetch", async () => Response.error())
  expect(await (await search(new Request(url))).json()).toEqual({ results: [tv] })
})
