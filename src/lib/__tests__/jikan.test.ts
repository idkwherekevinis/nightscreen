import fs from "fs"
import os from "os"
import path from "path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/log", () => ({ logEvent: () => undefined }))

const lookupAnimeIds = vi.fn()
vi.mock("@/lib/anime-ids", () => ({ lookupAnimeIds: (...args: unknown[]) => lookupAnimeIds(...args) }))

const { getEpisodeFlags, isSkippable, skippableEpisodes, parseAiring, __jikanTesting } = await import("@/lib/jikan")

const DAY = 24 * 60 * 60_000
const START = Date.parse("2026-12-14T00:00:00Z")

type Reply = { status?: number; body?: unknown; headers?: Record<string, string> }
type Handler = (url: string, signal?: AbortSignal) => Reply | Promise<Reply>

let dir: string
let calls: Array<{ url: string; at: number }>

/** A minimal Response: everything resolves in microtasks, so fake timers drive it all. */
function fakeResponse({ status = 200, body = {}, headers = {} }: Reply): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers(headers),
    body: null,
    json: async () => body,
  } as unknown as Response
}

function stubFetch(handler: Handler) {
  calls = []
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), at: Date.now() })
    return fakeResponse(await handler(String(url), init?.signal ?? undefined))
  })
}

/** Episodes 1..count, flagged as given, served 100 a page. */
function episodesPage(url: string, count: number, flags: Record<number, "filler" | "recap"> = {}): Reply {
  const page = Number(new URL(url).searchParams.get("page") ?? 1)
  const first = (page - 1) * 100 + 1
  const last = Math.min(count, page * 100)
  const data = []
  for (let ep = first; ep <= last; ep++) {
    data.push({ mal_id: ep, title: `Ep ${ep}`, filler: flags[ep] === "filler", recap: flags[ep] === "recap" })
  }
  return { body: { pagination: { last_visible_page: Math.ceil(count / 100), has_next_page: last < count }, data } }
}

function infoReply(airing: boolean): Reply {
  return { body: { data: { mal_id: 1, airing, status: airing ? "Currently Airing" : "Finished Airing" } } }
}

/** A show per MAL id: { count, flags, airing }. */
function showsHandler(shows: Record<number, { count: number; flags?: Record<number, "filler" | "recap">; airing?: boolean }>): Handler {
  return (url) => {
    const m = /\/anime\/(\d+)(\/episodes)?/.exec(url)
    const show = m ? shows[Number(m[1])] : undefined
    if (!m || !show) return { status: 404 }
    return m[2] ? episodesPage(url, show.count, show.flags) : infoReply(show.airing ?? false)
  }
}

/** Runs fake time forward until the promise settles. */
async function settle<T>(promise: Promise<T>, stepMs = 50, maxMs = 300_000): Promise<T> {
  let done = false
  let value: T | undefined
  let error: unknown
  promise.then(
    (v) => {
      done = true
      value = v
    },
    (e) => {
      done = true
      error = e
    },
  )
  for (let t = 0; !done && t <= maxMs; t += stepMs) await vi.advanceTimersByTimeAsync(stepMs)
  if (!done) throw new Error("promise did not settle")
  if (error) throw error
  return value as T
}

function pageCalls(malId: number): string[] {
  return calls.map((c) => c.url).filter((u) => u.includes(`/anime/${malId}/episodes`))
}

beforeEach(() => {
  vi.useFakeTimers({ now: START })
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-jikan-"))
  process.env.NIGHTSCREEN_DATA_DIR = dir
  __jikanTesting.reset()
  lookupAnimeIds.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  delete process.env.NIGHTSCREEN_DATA_DIR
  fs.rmSync(dir, { recursive: true, force: true })
})

describe("getEpisodeFlags", () => {
  it("follows pagination and reads the filler and recap flags", async () => {
    stubFetch(showsHandler({ 21: { count: 230, flags: { 2: "filler", 150: "recap", 230: "filler" } } }))
    const flags = await settle(getEpisodeFlags(21))
    expect(flags.size).toBe(230)
    expect(flags.get(2)).toEqual({ filler: true, recap: false })
    expect(flags.get(150)).toEqual({ filler: false, recap: true })
    expect(flags.get(230)).toEqual({ filler: true, recap: false })
    expect(flags.get(1)).toEqual({ filler: false, recap: false })
    expect(pageCalls(21)).toEqual([1, 2, 3].map((p) => `https://api.jikan.moe/v4/anime/21/episodes?page=${p}`))
    expect(calls.map((c) => c.url)).toContain("https://api.jikan.moe/v4/anime/21")
  })

  it("stops at 40 pages", async () => {
    stubFetch(showsHandler({ 21: { count: 9_000 } }))
    const flags = await settle(getEpisodeFlags(21))
    expect(pageCalls(21)).toHaveLength(40)
    expect(flags.size).toBe(4_000)
  })

  it("starts no more than 3 requests a second and 60 a minute, across calls", async () => {
    stubFetch(showsHandler({ 1: { count: 4_000 }, 2: { count: 3_000 }, 3: { count: 50 }, 4: { count: 50 } }))
    const results = await settle(
      Promise.all([getEpisodeFlags(1), getEpisodeFlags(2), getEpisodeFlags(3), getEpisodeFlags(4)]),
    )
    expect(results.map((r) => r.size)).toEqual([4_000, 3_000, 50, 50])
    const times = calls.map((c) => c.at)
    expect(times.length).toBe(41 + 31 + 2 + 2)
    for (let i = 0; i + 3 < times.length; i++) expect(times[i + 3] - times[i]).toBeGreaterThanOrEqual(1_000)
    for (let i = 0; i + 60 < times.length; i++) expect(times[i + 60] - times[i]).toBeGreaterThanOrEqual(60_000)
    // The first three go out at once.
    expect(times[2] - times[0]).toBeLessThan(1_000)
  })

  it("retries once after a 429, waiting for Retry-After", async () => {
    let limited = 1
    const inner = showsHandler({ 5: { count: 10, flags: { 3: "filler" } } })
    stubFetch((url) => {
      if (url.includes("/episodes") && limited-- > 0) return { status: 429, headers: { "retry-after": "5" } }
      return inner(url)
    })
    const flags = await settle(getEpisodeFlags(5))
    expect(flags.get(3)?.filler).toBe(true)
    const pages = calls.filter((c) => c.url.includes("/episodes"))
    expect(pages).toHaveLength(2)
    expect(pages[1].at - pages[0].at).toBeGreaterThanOrEqual(5_000)
  })

  it("waits 2 s without Retry-After and gives up after a second 429", async () => {
    stubFetch(() => ({ status: 429 }))
    const flags = await settle(getEpisodeFlags(5))
    expect(flags.size).toBe(0)
    expect(calls).toHaveLength(2)
    expect(calls[1].at - calls[0].at).toBeGreaterThanOrEqual(2_000)
  })

  it("caches to disk and reads the cache back after a restart", async () => {
    stubFetch(showsHandler({ 7: { count: 12, flags: { 5: "recap" } } }))
    await settle(getEpisodeFlags(7))
    const file = __jikanTesting.cachePath(7)
    expect(file).toBe(path.join(dir, "cache", "jikan", "7.json"))
    const disk = JSON.parse(fs.readFileSync(file, "utf8"))
    expect(disk).toMatchObject({ malId: 7, fetchedAt: START, airing: false })
    expect(disk.episodes).toHaveLength(12)

    const before = calls.length
    expect((await settle(getEpisodeFlags(7))).get(5)?.recap).toBe(true)
    __jikanTesting.reset() // a restart: memory gone, disk kept
    expect((await settle(getEpisodeFlags(7))).get(5)?.recap).toBe(true)
    expect(calls.length).toBe(before)
  })

  it("refreshes an airing show after 7 days, a finished one after 60", async () => {
    const shows = {
      8: { count: 3, airing: true, flags: {} as Record<number, "filler" | "recap"> },
      9: { count: 3, airing: false, flags: {} as Record<number, "filler" | "recap"> },
    }
    stubFetch(showsHandler(shows))
    await settle(Promise.all([getEpisodeFlags(8), getEpisodeFlags(9)]))
    shows[8].flags = { 2: "filler" }
    shows[9].flags = { 2: "filler" }

    vi.setSystemTime(START + 8 * DAY)
    let before = calls.length
    // Stale data comes back at once; the airing show refreshes in the background.
    expect((await settle(getEpisodeFlags(8))).get(2)?.filler).toBe(false)
    expect((await settle(getEpisodeFlags(9))).get(2)?.filler).toBe(false)
    await settle(__jikanTesting.pending())
    expect(pageCalls(8).length).toBe(2)
    expect(pageCalls(9).length).toBe(1)
    expect((await settle(getEpisodeFlags(8))).get(2)?.filler).toBe(true)
    expect(calls.length).toBe(before + 2)

    vi.setSystemTime(START + 61 * DAY)
    before = calls.length
    await settle(getEpisodeFlags(9))
    await settle(__jikanTesting.pending())
    expect(pageCalls(9).length).toBe(2)
    expect((await settle(getEpisodeFlags(9))).get(2)?.filler).toBe(true)
  })

  it("never throws, returns an empty map on failure and waits an hour to retry", async () => {
    stubFetch(() => {
      throw new Error("network down")
    })
    expect((await settle(getEpisodeFlags(11))).size).toBe(0)
    expect(calls).toHaveLength(1)
    expect((await settle(getEpisodeFlags(11))).size).toBe(0)
    expect(calls).toHaveLength(1)
    vi.setSystemTime(Date.now() + 61 * 60_000)
    expect((await settle(getEpisodeFlags(11))).size).toBe(0)
    expect(calls).toHaveLength(2)
    expect((await getEpisodeFlags(-1)).size).toBe(0)
    expect((await getEpisodeFlags(Number.NaN)).size).toBe(0)
  })

  it("keeps stale data when a refresh fails", async () => {
    stubFetch(showsHandler({ 12: { count: 4, flags: { 4: "filler" }, airing: true } }))
    await settle(getEpisodeFlags(12))
    vi.setSystemTime(START + 8 * DAY)
    stubFetch(() => ({ status: 500 }))
    expect((await settle(getEpisodeFlags(12))).get(4)?.filler).toBe(true)
    await settle(__jikanTesting.pending())
    expect(calls).toHaveLength(1)
    expect((await settle(getEpisodeFlags(12))).get(4)?.filler).toBe(true)
    expect(calls).toHaveLength(1) // within the hour: no retry
    const disk = JSON.parse(fs.readFileSync(__jikanTesting.cachePath(12), "utf8"))
    expect(disk.fetchedAt).toBe(START)
    expect(disk.failedAt).toBe(START + 8 * DAY)
  })

  it("times out a request after 10 s", async () => {
    stubFetch(
      (_url, signal) =>
        new Promise<Reply>((_resolve, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted")))),
    )
    const pending = getEpisodeFlags(13)
    await vi.advanceTimersByTimeAsync(9_000)
    expect(calls).toHaveLength(1)
    expect((await settle(pending)).size).toBe(0)
  })
})

describe("parseAiring", () => {
  it("reads Jikan's status", () => {
    expect(parseAiring({ data: { airing: true } })).toBe(true)
    expect(parseAiring({ data: { airing: false, status: "Not yet aired" } })).toBe(true)
    expect(parseAiring({ data: { airing: false, status: "Finished Airing" } })).toBe(false)
    expect(parseAiring({})).toBeNull()
  })
})

describe("isSkippable and skippableEpisodes", () => {
  // Two seasons, each its own MAL entry.
  function twoSeasons() {
    lookupAnimeIds.mockImplementation(async (_imdb: string, season: number, episode: number) => {
      if (season === 1) return { malId: 100, anidbId: 1, episodeInEntry: episode }
      if (season === 2) return { malId: 200, anidbId: 2, episodeInEntry: episode }
      return null
    })
  }

  it("maps each season to its MAL entry and fetches each entry once", async () => {
    twoSeasons()
    stubFetch(showsHandler({ 100: { count: 3, flags: { 2: "filler" } }, 200: { count: 3, flags: { 3: "recap" } } }))
    const episodes = [1, 2, 3].flatMap((e) => [
      { season: 1, episode: e },
      { season: 2, episode: e },
    ])
    const both = await settle(skippableEpisodes("tt1234567", episodes, { filler: true, recap: true }))
    expect([...both].sort()).toEqual(["1:2", "2:3"])
    expect(pageCalls(100)).toHaveLength(1)
    expect(pageCalls(200)).toHaveLength(1)

    const fillerOnly = await settle(skippableEpisodes("tt1234567", episodes, { filler: true, recap: false }))
    expect([...fillerOnly]).toEqual(["1:2"])
    expect((await settle(skippableEpisodes("tt1234567", episodes, { filler: false, recap: false }))).size).toBe(0)
  })

  it("passes hints through to the id lookup", async () => {
    twoSeasons()
    stubFetch(showsHandler({ 100: { count: 3 } }))
    await settle(skippableEpisodes("tt1234567", [{ season: 1, episode: 2, absoluteEpisode: 2 }], { filler: true, recap: false }, { tvdbId: 55 }))
    expect(lookupAnimeIds).toHaveBeenCalledWith("tt1234567", 1, 2, { tvdbId: 55, absoluteEpisode: 2 })
  })

  it("returns what is known when the budget runs out, and keeps filling the cache", async () => {
    twoSeasons()
    const inner = showsHandler({ 100: { count: 3, flags: { 1: "filler" } }, 200: { count: 3, flags: { 1: "filler" } } })
    let slow = true
    stubFetch((url, signal) => {
      if (slow && url.includes("/anime/200/episodes")) {
        return new Promise<Reply>((resolve, reject) => {
          const t = setTimeout(() => resolve(inner(url) as Reply), 6_000)
          signal?.addEventListener("abort", () => {
            clearTimeout(t)
            reject(new Error("aborted"))
          })
        })
      }
      return inner(url)
    })
    const episodes = [
      { season: 1, episode: 1 },
      { season: 2, episode: 1 },
    ]
    const pending = skippableEpisodes("tt1234567", episodes, { filler: true, recap: false })
    await vi.advanceTimersByTimeAsync(4_000)
    expect([...(await pending)]).toEqual(["1:1"])
    // The slow entry finishes in the background and is cached for next time.
    await settle(__jikanTesting.pending())
    slow = false
    const again = await settle(skippableEpisodes("tt1234567", episodes, { filler: true, recap: false }))
    expect([...again].sort()).toEqual(["1:1", "2:1"])
    expect(pageCalls(200)).toHaveLength(1)
  })

  it("isSkippable says false whenever anything is unknown", async () => {
    twoSeasons()
    stubFetch(showsHandler({ 100: { count: 3, flags: { 2: "filler", 3: "recap" } } }))
    const opts = { filler: true, recap: false }
    expect(await settle(isSkippable("tt1234567", 1, 2, opts))).toBe(true)
    expect(await settle(isSkippable("tt1234567", 1, 3, opts))).toBe(false)
    expect(await settle(isSkippable("tt1234567", 1, 3, { filler: false, recap: true }))).toBe(true)
    expect(await settle(isSkippable("tt1234567", 1, 9, opts))).toBe(false) // not in Jikan's list
    expect(await settle(isSkippable("tt1234567", 3, 1, opts))).toBe(false) // no mapping
    expect(await settle(isSkippable("tt1234567", 2, 1, opts))).toBe(false) // entry 200 unknown to Jikan
    expect(await isSkippable("tt1234567", 1, 2, { filler: false, recap: false })).toBe(false)
    lookupAnimeIds.mockRejectedValueOnce(new Error("boom"))
    expect(await settle(isSkippable("tt1234567", 1, 2, opts))).toBe(false)
  })
})
