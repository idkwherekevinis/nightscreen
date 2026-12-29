import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { DEFAULT_STORE, type AppStore } from "@/lib/types"

const store: AppStore = structuredClone(DEFAULT_STORE)
store.runtime = {
  ...store.runtime,
  running: true,
  sleep: { at: new Date(Date.now() - 1000).toISOString() },
  nowPlaying: {
    showId: "a",
    showName: "A",
    imdbId: "tt1",
    episodeId: "tt1:1:1",
    season: 1,
    episode: 1,
    episodeName: "One",
    label: "S1E1",
    deepLink: "",
    startedAt: new Date().toISOString(),
    advanceAt: new Date(Date.now() + 60_000).toISOString(),
  },
}

const readStore = vi.fn(async () => store)
const updateStore = vi.fn()
const writeStore = vi.fn()
vi.mock("@/lib/store", () => ({ readStore, updateStore, writeStore }))

const { GET } = await import("@/app/api/status/route")

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe("GET /api/status", () => {
  it("polling it writes nothing and arms or clears no timers", async () => {
    const before = vi.getTimerCount()
    const setTimer = vi.spyOn(globalThis, "setTimeout")
    const clearTimer = vi.spyOn(globalThis, "clearTimeout")
    const snapshot = JSON.stringify(store)

    for (let i = 0; i < 5; i++) {
      const res = await GET(new Request("http://127.0.0.1:3847/api/status"))
      expect(res.status).toBe(200)
      expect((await res.json()).runtime.running).toBe(true)
    }

    expect(readStore).toHaveBeenCalledTimes(5)
    expect(updateStore).not.toHaveBeenCalled()
    expect(writeStore).not.toHaveBeenCalled()
    expect(setTimer).not.toHaveBeenCalled()
    expect(clearTimer).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(before)
    expect(JSON.stringify(store)).toBe(snapshot)
  })
})
