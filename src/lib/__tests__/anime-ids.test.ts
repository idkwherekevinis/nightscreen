import fs from "fs"
import os from "os"
import path from "path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/log", () => ({ logEvent: () => undefined }))

const { lookupAnimeIds, rowsFromList, __animeIdsTesting, ANIME_IDS_URL } = await import("@/lib/anime-ids")

// Shaped like Kometa's anime_ids.json: keyed by AniDB id.
const LIST = {
  // Frieren-like: one IMDb id, two cours in TVDB season 1, a second season.
  "100": { tvdb_id: 500, tvdb_season: 1, tvdb_epoffset: 0, imdb_id: "tt2000001", mal_id: 1001, anilist_id: 2001 },
  "101": { tvdb_id: 500, tvdb_season: 1, tvdb_epoffset: 12, mal_id: 1002, anilist_id: 2002 },
  "102": { tvdb_id: 500, tvdb_season: 2, tvdb_epoffset: 0, mal_id: 1003, anilist_id: 2003 },
  "103": { tvdb_id: 500, tvdb_season: 0, tvdb_epoffset: 0, mal_id: 1004 },
  // Long runner in absolute numbering, found only through its TVDB id.
  "200": { tvdb_id: 600, tvdb_season: -1, tvdb_epoffset: 0, mal_id: "21,999", anilist_id: 21 },
  // A film.
  "300": { tvdb_epoffset: 0, imdb_id: "tt3000001,tt3000002", mal_id: 3001, anilist_id: 3001 },
  // Entries with nothing to look up with are dropped.
  "400": { tvdb_id: 700, tvdb_season: 1, tvdb_epoffset: 0 },
}

type Handler = (url: string, init?: RequestInit) => Promise<Response> | Response

let dir: string
let now = Date.parse("2026-12-14T00:00:00Z")
let calls: string[]

function stubFetch(handler: Handler) {
  calls = []
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    calls.push(String(url))
    return handler(String(url), init)
  })
}

function listResponse(body: unknown = LIST, headers: Record<string, string> = {}) {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), { status: 200, headers })
}

function cinemeta(url: string): Response | null {
  if (!url.includes("cinemeta")) return null
  if (url.includes("tt6000001")) {
    const videos = [
      ...Array.from({ length: 10 }, (_, i) => ({ id: `a${i}`, season: 1, episode: i + 1 })),
      ...Array.from({ length: 5 }, (_, i) => ({ id: `b${i}`, season: 2, episode: i + 1 })),
    ]
    return new Response(JSON.stringify({ meta: { id: "tt6000001", name: "Long", tvdb_id: "600", videos } }))
  }
  return new Response(JSON.stringify({ meta: { id: "x", name: "X", videos: [] } }))
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-anime-ids-"))
  process.env.NIGHTSCREEN_DATA_DIR = dir
  now = Date.parse("2026-12-14T00:00:00Z")
  __animeIdsTesting.reset()
  __animeIdsTesting.setNow(() => now)
})

afterEach(() => {
  vi.unstubAllGlobals()
  delete process.env.NIGHTSCREEN_DATA_DIR
  fs.rmSync(dir, { recursive: true, force: true })
})

describe("rowsFromList", () => {
  it("keeps entries with a MAL or AniList id and splits id lists", () => {
    const rows = rowsFromList(LIST)!
    expect(rows.map((r) => r[0])).not.toContain(400)
    const long = rows.find((r) => r[0] === 200)!
    expect(long[1]).toBe(21)
    expect(rows.find((r) => r[0] === 300)![6]).toEqual(["tt3000001", "tt3000002"])
  })

  it("rejects things that aren't the list", () => {
    expect(rowsFromList([1, 2])).toBeNull()
    expect(rowsFromList("x")).toBeNull()
    expect(rowsFromList({})).toBeNull()
  })
})

describe("lookupAnimeIds", () => {
  it("picks the entry for the season and maps the episode into it", async () => {
    stubFetch((url) => cinemeta(url) ?? listResponse())
    expect(await lookupAnimeIds("tt2000001", 1, 5)).toEqual({ malId: 1001, anilistId: 2001, anidbId: 100, episodeInEntry: 5 })
    expect(await lookupAnimeIds("tt2000001", 1, 15)).toEqual({ malId: 1002, anilistId: 2002, anidbId: 101, episodeInEntry: 3 })
    expect(await lookupAnimeIds("tt2000001", 2, 4)).toEqual({ malId: 1003, anilistId: 2003, anidbId: 102, episodeInEntry: 4 })
    // Downloaded once, never asked Cinemeta (the TVDB id came from the list).
    expect(calls.filter((u) => u === ANIME_IDS_URL)).toHaveLength(1)
    expect(calls.some((u) => u.includes("cinemeta"))).toBe(false)
  })

  it("finds a show through Cinemeta's TVDB id and counts absolute episodes", async () => {
    stubFetch((url) => cinemeta(url) ?? listResponse())
    expect(await lookupAnimeIds("tt6000001", 1, 3)).toEqual({ malId: 21, anilistId: 21, anidbId: 200, episodeInEntry: 3 })
    // Season 2 episode 4 is episode 14 overall (season 1 has 10).
    expect(await lookupAnimeIds("tt6000001", 2, 4)).toMatchObject({ anidbId: 200, episodeInEntry: 14 })
  })

  it("uses hints instead of asking Cinemeta", async () => {
    stubFetch((url) => cinemeta(url) ?? listResponse())
    expect(await lookupAnimeIds("tt6000009", 3, 2, { tvdbId: 600, absoluteEpisode: 40 })).toMatchObject({
      anidbId: 200,
      episodeInEntry: 40,
    })
    expect(calls.some((u) => u.includes("cinemeta"))).toBe(false)
  })

  it("returns a film by its IMDb id", async () => {
    stubFetch((url) => cinemeta(url) ?? listResponse())
    expect(await lookupAnimeIds("tt3000002")).toEqual({ malId: 3001, anilistId: 3001, anidbId: 300 })
  })

  it("takes a lone entry without season data as it is", async () => {
    stubFetch((url) => cinemeta(url) ?? listResponse())
    expect(await lookupAnimeIds("tt3000001", 1, 7)).toMatchObject({ anidbId: 300, episodeInEntry: 7 })
  })

  it("returns null for unknown shows, seasons and bad ids", async () => {
    stubFetch((url) => cinemeta(url) ?? listResponse())
    expect(await lookupAnimeIds("tt9999999", 1, 1)).toBeNull()
    expect(await lookupAnimeIds("tt2000001", 5, 1)).toBeNull()
    expect(await lookupAnimeIds("not-an-id", 1, 1)).toBeNull()
  })

  it("returns null on bad JSON and doesn't retry right away", async () => {
    stubFetch(() => listResponse("{not json"))
    expect(await lookupAnimeIds("tt2000001", 1, 1)).toBeNull()
    expect(await lookupAnimeIds("tt2000001", 1, 1)).toBeNull()
    expect(calls).toHaveLength(1)
    now += 2 * 60 * 60_000
    stubFetch((url) => cinemeta(url) ?? listResponse())
    expect(await lookupAnimeIds("tt2000001", 1, 1)).toMatchObject({ anidbId: 100 })
  })

  it("returns null on HTTP errors", async () => {
    stubFetch(() => new Response("nope", { status: 500 }))
    expect(await lookupAnimeIds("tt2000001", 1, 1)).toBeNull()
  })

  it("gives up on a download that hangs", async () => {
    __animeIdsTesting.setTimeoutMs(30)
    stubFetch(
      (_url, init) =>
        new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))
        }),
    )
    expect(await lookupAnimeIds("tt2000001", 1, 1)).toBeNull()
  })

  it("refuses a list over 20 MB", async () => {
    stubFetch(() => new Response("{}", { headers: { "content-length": String(25 * 1024 * 1024) } }))
    expect(await lookupAnimeIds("tt2000001", 1, 1)).toBeNull()
  })

  it("reuses the disk cache in a new process", async () => {
    stubFetch((url) => cinemeta(url) ?? listResponse())
    await lookupAnimeIds("tt2000001", 1, 1)
    expect(fs.existsSync(path.join(dir, "cache", "anime-ids.json"))).toBe(true)

    __animeIdsTesting.reset()
    __animeIdsTesting.setNow(() => now + 60 * 60_000)
    stubFetch(() => {
      throw new Error("offline")
    })
    expect(await lookupAnimeIds("tt2000001", 1, 15)).toMatchObject({ anidbId: 101 })
    expect(calls).toHaveLength(0)
  })

  it("refreshes once a day in the background, keeping the old list meanwhile", async () => {
    stubFetch((url) => cinemeta(url) ?? listResponse(LIST, { etag: '"v1"' }))
    await lookupAnimeIds("tt2000001", 1, 1)

    now += 25 * 60 * 60_000
    const updated = { ...LIST, "100": { ...LIST["100"], mal_id: 4242 } }
    const seen: Array<string | null> = []
    stubFetch((url, init) => {
      seen.push(new Headers(init?.headers).get("if-none-match"))
      return cinemeta(url) ?? listResponse(updated, { etag: '"v2"' })
    })
    // The stale list answers straight away.
    expect(await lookupAnimeIds("tt2000001", 1, 1)).toMatchObject({ malId: 1001 })
    await __animeIdsTesting.pending()
    expect(seen).toEqual(['"v1"'])
    expect(await lookupAnimeIds("tt2000001", 1, 1)).toMatchObject({ malId: 4242 })
    expect(calls.filter((u) => u === ANIME_IDS_URL)).toHaveLength(1)
  })

  it("keeps the list on 304 Not Modified", async () => {
    stubFetch((url) => cinemeta(url) ?? listResponse(LIST, { etag: '"v1"' }))
    await lookupAnimeIds("tt2000001", 1, 1)
    now += 25 * 60 * 60_000
    stubFetch(() => new Response(null, { status: 304 }))
    await lookupAnimeIds("tt2000001", 1, 1)
    await __animeIdsTesting.pending()
    now += 60 * 60_000
    expect(await lookupAnimeIds("tt2000001", 1, 13)).toMatchObject({ anidbId: 101, episodeInEntry: 1 })
    expect(calls).toHaveLength(1)
  })
})

describe("specials", () => {
  it("map only when the show has a single special entry", async () => {
    stubFetch((url) => cinemeta(url) ?? listResponse())
    expect(await lookupAnimeIds("tt2000001", 0, 1)).toMatchObject({ anidbId: 103, episodeInEntry: 1 })
    const crowded = { ...LIST, "104": { tvdb_id: 500, tvdb_season: 0, tvdb_epoffset: 0, mal_id: 1005 } }
    __animeIdsTesting.reset()
    __animeIdsTesting.setNow(() => now + 25 * 60 * 60_000)
    fs.rmSync(path.join(dir, "cache"), { recursive: true, force: true })
    stubFetch((url) => cinemeta(url) ?? listResponse(crowded))
    expect(await lookupAnimeIds("tt2000001", 0, 1)).toBeNull()
  })
})
