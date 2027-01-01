import { afterEach, describe, expect, it, vi } from "vitest"
import { episodesFromMeta, getSeriesMeta, parseRuntimeMinutes, seriesRuntimeMinutes } from "@/lib/cinemeta"

it("leaves missing runtimes to the shelf and prefers per-episode durations", () => {
  const videos = [
    { id: "a", season: 1, episode: 1, runtime: "42 min" },
    { id: "b", season: 1, episode: 2 },
  ]
  const show = { id: "tt1", name: "A", videos }
  expect(episodesFromMeta(show).map(e => e.runtimeMinutes)).toEqual([42, undefined])
  expect(episodesFromMeta({ ...show, runtime: "20 min" }).map(e => e.runtimeMinutes)).toEqual([42, 20])
})

describe("parseRuntimeMinutes", () => {
  it("adds hours and minutes", () => {
    expect(parseRuntimeMinutes("2h 10min")).toBe(130)
    expect(parseRuntimeMinutes("1h")).toBe(60)
    expect(parseRuntimeMinutes("1 hr 30 mins")).toBe(90)
  })

  it("reads plain minutes", () => {
    expect(parseRuntimeMinutes("24 min")).toBe(24)
    expect(parseRuntimeMinutes("130 min")).toBe(130)
  })

  it("falls back to an episode's usual length", () => {
    expect(parseRuntimeMinutes(undefined)).toBe(24)
    expect(parseRuntimeMinutes("N/A")).toBe(24)
  })
})

describe("seriesRuntimeMinutes", () => {
  it("ignores a whole-run total listed as the runtime", () => {
    expect(seriesRuntimeMinutes("600 min")).toBe(24)
    expect(seriesRuntimeMinutes("24 min")).toBe(24)
    expect(seriesRuntimeMinutes("45 min")).toBe(45)
  })
})

describe("Cinemeta requests", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("give up after a while instead of hanging", async () => {
    let signal: AbortSignal | null | undefined
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      signal = init?.signal
      return new Response(JSON.stringify({ meta: { id: "tt1", name: "A" } }))
    })
    await getSeriesMeta("tt1")
    expect(signal).toBeInstanceOf(AbortSignal)
  })
})
