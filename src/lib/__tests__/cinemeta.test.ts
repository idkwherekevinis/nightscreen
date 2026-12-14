import { afterEach, describe, expect, it, vi } from "vitest"
import { getSeriesMeta, parseRuntimeMinutes } from "@/lib/cinemeta"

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
