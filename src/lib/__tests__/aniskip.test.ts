import fs from "fs"
import os from "os"
import path from "path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/log", () => ({ logEvent: () => undefined }))

const {
  getSkipTimes,
  parseAniSkip,
  skipTimesToChapters,
  skipTimesToScriptOpts,
  mpvSkipArgs,
  __aniskipTesting,
} = await import("@/lib/aniskip")

const BODY = {
  found: true,
  results: [
    { interval: { startTime: 85.23, endTime: 175.1 }, skipType: "op", skipId: "a", episodeLength: 1420 },
    { interval: { startTime: 80, endTime: 170 }, skipType: "op", skipId: "b", episodeLength: 1420 },
    { interval: { startTime: 1290, endTime: 1380 }, skipType: "mixed-ed", skipId: "c", episodeLength: 1421 },
    { interval: { startTime: 0, endTime: 40 }, skipType: "recap", skipId: "d", episodeLength: 1420 },
    { interval: { startTime: 5, endTime: 2 }, skipType: "ed", skipId: "e", episodeLength: 1420 },
  ],
  message: "Successfully found skip times",
  statusCode: 200,
}

let calls: string[]
let now = 1_000_000

function stubFetch(handler: (url: string, init?: RequestInit) => Promise<Response> | Response) {
  calls = []
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    calls.push(String(url))
    return handler(String(url), init)
  })
}

beforeEach(() => {
  now = 1_000_000
  __aniskipTesting.reset()
  __aniskipTesting.setNow(() => now)
})

afterEach(() => vi.unstubAllGlobals())

describe("parseAniSkip", () => {
  it("keeps the first of each kind, merges mixed types and sorts", () => {
    expect(parseAniSkip(BODY, 1420)).toEqual([
      { kind: "recap", start: 0, end: 40 },
      { kind: "op", start: 85.23, end: 175.1 },
      { kind: "ed", start: 1290, end: 1380 },
    ])
  })

  it("drops submissions timed against a different cut or past the end", () => {
    const body = {
      results: [
        { interval: { startTime: 10, endTime: 100 }, skipType: "op", episodeLength: 1800 },
        { interval: { startTime: 1300, endTime: 1500 }, skipType: "ed", episodeLength: 1420 },
      ],
    }
    expect(parseAniSkip(body, 1420)).toEqual([])
  })

  it("survives junk", () => {
    expect(parseAniSkip(null)).toEqual([])
    expect(parseAniSkip({ results: "x" })).toEqual([])
    expect(parseAniSkip({ results: [null, { skipType: "op" }, { skipType: "op", interval: { startTime: "1", endTime: 9 } }] })).toEqual([])
  })
})

describe("getSkipTimes", () => {
  it("asks AniSkip for all kinds with the episode length", async () => {
    stubFetch(() => new Response(JSON.stringify(BODY)))
    const skips = await getSkipTimes(52991, 3, 1420.4)
    expect(skips.map((s) => s.kind)).toEqual(["recap", "op", "ed"])
    expect(calls[0]).toBe(
      "https://api.aniskip.com/v2/skip-times/52991/3?types[]=op&types[]=ed&types[]=recap&types[]=mixed-op&types[]=mixed-ed&episodeLength=1420",
    )
  })

  it("sends episodeLength=0 when the length is unknown", async () => {
    stubFetch(() => new Response(JSON.stringify(BODY)))
    await getSkipTimes(1, 1)
    expect(calls[0]).toMatch(/episodeLength=0$/)
  })

  it("reuses cached answers for a day, then asks again", async () => {
    stubFetch(() => new Response(JSON.stringify(BODY)))
    const first = await getSkipTimes(1, 1, 1420)
    first[0].start = 999 // callers can't change the cache
    expect(await getSkipTimes(1, 1, 1420)).toEqual(parseAniSkip(BODY, 1420))
    expect(calls).toHaveLength(1)
    now += 25 * 60 * 60_000
    await getSkipTimes(1, 1, 1420)
    expect(calls).toHaveLength(2)
  })

  it("shares one request between simultaneous callers", async () => {
    stubFetch(() => new Response(JSON.stringify(BODY)))
    await Promise.all([getSkipTimes(2, 1), getSkipTimes(2, 1), getSkipTimes(2, 1)])
    expect(calls).toHaveLength(1)
  })

  it("caches 'not found' and keeps at most 200 entries", async () => {
    stubFetch(() => new Response(JSON.stringify({ found: false, results: [] }), { status: 404 }))
    expect(await getSkipTimes(3, 1)).toEqual([])
    await getSkipTimes(3, 1)
    expect(calls).toHaveLength(1)
    for (let ep = 1; ep <= 250; ep++) await getSkipTimes(4, ep)
    expect(__aniskipTesting.cacheSize()).toBe(200)
  })

  it("returns [] on errors, bad JSON and timeouts, and retries later", async () => {
    stubFetch(() => new Response("oops", { status: 500 }))
    expect(await getSkipTimes(5, 1)).toEqual([])
    stubFetch(() => new Response("{bad"))
    expect(await getSkipTimes(6, 1)).toEqual([])

    __aniskipTesting.setTimeoutMs(20)
    stubFetch(
      (_url, init) =>
        new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))
        }),
    )
    expect(await getSkipTimes(7, 1)).toEqual([])
    expect(await getSkipTimes(7, 1)).toEqual([]) // not asked again straight away
    expect(calls).toHaveLength(1)
    now += 11 * 60_000
    stubFetch(() => new Response(JSON.stringify(BODY)))
    expect(await getSkipTimes(7, 1)).toHaveLength(3)
  })

  it("rejects bad ids without asking", async () => {
    stubFetch(() => new Response(JSON.stringify(BODY)))
    expect(await getSkipTimes(0, 1)).toEqual([])
    expect(await getSkipTimes(1, 1.5)).toEqual([])
    expect(await getSkipTimes(Number.NaN, 1)).toEqual([])
    expect(calls).toHaveLength(0)
  })
})

describe("skipTimesToChapters", () => {
  it("writes ffmetadata chapters with filler between the ranges", () => {
    const text = skipTimesToChapters(
      [
        { kind: "op", start: 85.2, end: 175.1 },
        { kind: "ed", start: 1290, end: 1380 },
      ],
      1420,
    )
    expect(text).toBe(
      [
        ";FFMETADATA1",
        "",
        "[CHAPTER]",
        "TIMEBASE=1/1000",
        "START=0",
        "END=85200",
        "title=Episode",
        "",
        "[CHAPTER]",
        "TIMEBASE=1/1000",
        "START=85200",
        "END=175100",
        "title=Opening",
        "",
        "[CHAPTER]",
        "TIMEBASE=1/1000",
        "START=175100",
        "END=1290000",
        "title=Episode",
        "",
        "[CHAPTER]",
        "TIMEBASE=1/1000",
        "START=1290000",
        "END=1380000",
        "title=Ending",
        "",
        "[CHAPTER]",
        "TIMEBASE=1/1000",
        "START=1380000",
        "END=1420000",
        "title=Episode",
        "",
      ].join("\n"),
    )
  })

  it("starts with the recap when it starts at 0 and ends at the last range without a duration", () => {
    const text = skipTimesToChapters([{ kind: "recap", start: 0, end: 30 }])
    expect(text.match(/title=/g)).toHaveLength(1)
    expect(text).toContain("title=Recap")
    expect(text).toContain("END=30000")
  })

  it("is empty with nothing to mark", () => {
    expect(skipTimesToChapters([])).toBe("")
    expect(skipTimesToChapters([{ kind: "op", start: 10, end: 5 }])).toBe("")
  })
})

describe("skipTimesToScriptOpts", () => {
  it("joins valid ranges with + in start order", () => {
    expect(
      skipTimesToScriptOpts([
        { kind: "ed", start: 1290, end: 1380 },
        { kind: "op", start: 85.23, end: 175.06 },
      ]),
    ).toBe("op:85.2-175.1+ed:1290-1380")
  })

  it("drops invalid and overlapping ranges and keeps at most 6", () => {
    const bad = [
      { kind: "op", start: -1, end: 10 },
      { kind: "op", start: Number.NaN, end: 10 },
      { kind: "op", start: 10, end: Number.POSITIVE_INFINITY },
      { kind: "op", start: 0, end: 5000 },
      { kind: "credits", start: 0, end: 10 },
      { kind: "op", start: 50, end: 40 },
    ] as never
    expect(skipTimesToScriptOpts(bad)).toBe("")
    expect(
      skipTimesToScriptOpts([
        { kind: "op", start: 10, end: 100 },
        { kind: "recap", start: 50, end: 60 },
      ]),
    ).toBe("op:10-100")
    const many = Array.from({ length: 9 }, (_, i) => ({ kind: "op" as const, start: i * 100, end: i * 100 + 50 }))
    expect(skipTimesToScriptOpts(many).split("+")).toHaveLength(6)
  })
})

describe("mpvSkipArgs", () => {
  let dir: string
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-skip-"))
    fs.mkdirSync(path.join(dir, "scripts"))
    fs.writeFileSync(path.join(dir, "scripts", "mpv-skip.lua"), "-- test")
    process.env.NIGHTSCREEN_APP_ROOT = dir
  })
  afterEach(() => {
    delete process.env.NIGHTSCREEN_APP_ROOT
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const skips = [{ kind: "op" as const, start: 85.2, end: 175.1 }]

  it("loads the script and appends its options without replacing others", () => {
    expect(mpvSkipArgs(skips, "auto")).toEqual([
      `--script=${path.join(dir, "scripts", "mpv-skip.lua")}`,
      "--script-opts-append=nightscreen-skip-times=op:85.2-175.1",
      "--script-opts-append=nightscreen-skip-auto=yes",
    ])
    expect(mpvSkipArgs(skips, "button")[2]).toBe("--script-opts-append=nightscreen-skip-auto=no")
  })

  it("adds nothing when off, empty or the script is missing", () => {
    expect(mpvSkipArgs(skips, "off")).toEqual([])
    expect(mpvSkipArgs([], "auto")).toEqual([])
    fs.rmSync(path.join(dir, "scripts", "mpv-skip.lua"))
    expect(mpvSkipArgs(skips, "auto")).toEqual([])
  })
})
