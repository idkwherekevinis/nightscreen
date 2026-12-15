import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const logged: { message: string; extra: unknown }[] = []
vi.mock("@/lib/log", () => ({
  logEvent: (_scope: string, message: string, extra?: unknown) => logged.push({ message, extra }),
}))
vi.mock("@/lib/anime-ids", () => ({ lookupAnimeIds: async () => null }))
vi.mock("@/lib/store", () => ({ readStore: async () => ({}) }))
vi.mock("@/lib/playback-prefs", () => ({ currentPrefs: async () => ({ audioPreference: "original" }) }))

let dnsTable: Record<string, string[]> = {}
const lookupMock = vi.fn(async (host: string) => {
  const list = dnsTable[host]
  if (!list) throw new Error(`ENOTFOUND ${host}`)
  return list.map((address) => ({ address, family: 4 }))
})
vi.mock("dns/promises", () => ({ lookup: lookupMock, default: { lookup: lookupMock } }))

const { fetchSeriesStreams, sanitizeStream } = await import("@/lib/streams")

const HASH = "0123456789abcdef0123456789abcdef01234567"

beforeEach(() => {
  dnsTable = { "addon.example": ["93.184.215.14"], "lan.example": ["192.168.1.9"] }
  logged.length = 0
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe("sanitizeStream", () => {
  it("keeps well-formed torrent and direct streams", () => {
    expect(sanitizeStream({ infoHash: HASH.toUpperCase(), fileIdx: 3, title: "Ep 1" })).toEqual({
      infoHash: HASH.toUpperCase(),
      fileIdx: 3,
      title: "Ep 1",
    })
    expect(sanitizeStream({ url: "https://cdn.example/ep1.mkv", name: "Direct" })).toEqual({
      url: "https://cdn.example/ep1.mkv",
      name: "Direct",
    })
  })

  it("drops streams with malformed fields", () => {
    expect(sanitizeStream({ infoHash: "../../etc" })).toBeNull()
    expect(sanitizeStream({ infoHash: HASH.slice(1) })).toBeNull()
    expect(sanitizeStream({ infoHash: HASH, fileIdx: -1 })).toBeNull()
    expect(sanitizeStream({ infoHash: HASH, fileIdx: 1.5 })).toBeNull()
    expect(sanitizeStream({ infoHash: HASH, fileIdx: 10_000 })).toBeNull()
    expect(sanitizeStream({ infoHash: HASH, fileIdx: "2" })).toBeNull()
    expect(sanitizeStream({ url: "file:///etc/passwd" })).toBeNull()
    expect(sanitizeStream({ url: "--script=/tmp/x.lua" })).toBeNull()
    expect(sanitizeStream({ url: "https://a.example/x y" })).toBeNull()
    expect(sanitizeStream({ title: "Configure me" })).toBeNull()
    expect(sanitizeStream("junk")).toBeNull()
  })

  it("keeps a good infoHash when only its url is bad, and drops odd text fields", () => {
    expect(sanitizeStream({ infoHash: HASH, url: "javascript:x", title: 7 })).toEqual({ infoHash: HASH })
  })
})

describe("fetchSeriesStreams", () => {
  it("drops bad streams from an addon and logs its URL redacted", async () => {
    const key = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          streams: [
            { infoHash: HASH, fileIdx: 0, title: "Show 1080p" },
            { infoHash: "not-a-hash", title: "Bad" },
            { url: "file:///etc/shadow", title: "Worse" },
          ],
        }),
      ),
    )
    const streams = await fetchSeriesStreams("tt1", 1, 1, "series", [
      `https://addon.example/realdebrid=${key}`,
    ], "original")
    expect(streams).toEqual([{ infoHash: HASH, fileIdx: 0, title: "Show 1080p" }])
    expect(JSON.stringify(logged)).not.toContain(key)
  })

  it("won't fetch from an addon on a private address", async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)
    const streams = await fetchSeriesStreams("tt1", 1, 1, "series", [
      "https://lan.example",
      "https://169.254.169.254/latest",
    ], "original")
    expect(streams).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("still asks a local addon the owner set in the environment", async () => {
    vi.stubEnv("NIGHTSCREEN_STREAM_ADDONS", "http://127.0.0.1:7000")
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ streams: [{ infoHash: HASH }] })))
    const streams = await fetchSeriesStreams("tt1", 1, 1, "series", ["http://127.0.0.1:7000"], "original")
    expect(streams).toHaveLength(1)
  })
})

describe("torrents that stalled before", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("are passed over for the next stream", async () => {
    const { resolveFirstPlayable } = await import("@/lib/streams")
    const { markDead, forgetEngines } = await import("@/lib/stream-engines")
    const pack = "b".repeat(40)
    const single = "c".repeat(40)
    const opened: string[] = []
    vi.stubGlobal("fetch", async (url: string) => {
      opened.push(url)
      return new Response("{}")
    })
    markDead(pack)
    const result = await resolveFirstPlayable([
      { infoHash: pack, fileIdx: 14, title: "Complete series pack" },
      { infoHash: single, fileIdx: 0, title: "Single episode" },
    ])
    expect(result?.stream.infoHash).toBe(single)
    expect(opened.some((u) => u.includes(pack))).toBe(false)
    forgetEngines()
  })
})

describe("a torrent the streaming server can't open in time", () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it("is kept out of picks only once it times out a second time", async () => {
    const { resolveFirstPlayable } = await import("@/lib/streams")
    const { isDead, forgetEngines } = await import("@/lib/stream-engines")
    const slow = "e".repeat(40)
    const good = "f".repeat(40)
    const opened: string[] = []
    vi.stubGlobal("fetch", async (url: string) => {
      opened.push(url)
      if (url.includes(`${slow}/create`)) {
        const err = new Error("The operation was aborted due to timeout")
        err.name = "TimeoutError"
        throw err
      }
      return new Response("{}")
    })
    const streams = [
      { infoHash: slow, fileIdx: 3, title: "No peers" },
      { infoHash: good, fileIdx: 0, title: "Healthy" },
    ]
    expect((await resolveFirstPlayable(streams))?.stream.infoHash).toBe(good)
    // Once can be a busy server: tried again next time, and not removed meanwhile.
    expect(isDead(slow)).toBe(false)
    expect(opened.some((u) => u.endsWith(`${slow}/remove`))).toBe(false)
    expect((await resolveFirstPlayable(streams))?.stream.infoHash).toBe(good)
    expect(isDead(slow)).toBe(true)
    forgetEngines()
  })

  it("stops trying more streams once the episode's time is up", async () => {
    const { resolveFirstPlayable } = await import("@/lib/streams")
    const { forgetEngines } = await import("@/lib/stream-engines")
    vi.useFakeTimers()
    const tries: string[] = []
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.endsWith("/create")) {
        tries.push(url)
        vi.advanceTimersByTime(40_000)
        return new Response("busy", { status: 500 })
      }
      return new Response("{}")
    })
    const result = await resolveFirstPlayable(
      ["1", "2", "3", "4", "5"].map((c) => ({ infoHash: c.repeat(40), title: c })),
      5,
      75_000,
    )
    expect(result).toBeNull()
    expect(tries).toHaveLength(2)
    forgetEngines()
  })
})

describe("a streaming server where every create times out", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("stops trying more streams and says the server looks busy", async () => {
    const { resolveFirstPlayable } = await import("@/lib/streams")
    const { forgetEngines, isDead, serverLooksBusy } = await import("@/lib/stream-engines")
    const tries: string[] = []
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.endsWith("/create")) {
        tries.push(url)
        const err = new Error("The operation was aborted due to timeout")
        err.name = "TimeoutError"
        throw err
      }
      return new Response("{}")
    })
    const streams = ["1", "2", "3", "4", "5"].map((c) => ({ infoHash: c.repeat(40), title: c }))
    expect(await resolveFirstPlayable(streams, 5, 10 * 60_000)).toBeNull()
    expect(tries).toHaveLength(3)
    expect(serverLooksBusy()).toBe(true)
    // None of them is blamed for it yet.
    expect(streams.some((s) => isDead(s.infoHash))).toBe(false)
    forgetEngines()
    expect(serverLooksBusy()).toBe(false)
  })
})
