import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { DEFAULT_POLICY, DEFAULT_STORE, type AppStore } from "@/lib/types"

// ---- In-memory store -------------------------------------------------------
let memStore: AppStore
vi.mock("@/lib/store", () => ({
  readStore: async () => structuredClone(memStore),
  writeStore: async (s: AppStore) => {
    memStore = structuredClone(s)
  },
  updateStore: async (mutator: (s: AppStore) => AppStore | void) => {
    const current = structuredClone(memStore)
    const next = mutator(current) ?? current
    memStore = structuredClone(next)
    return structuredClone(next)
  },
}))

vi.mock("@/lib/log", () => ({ logEvent: () => undefined }))
vi.mock("@/lib/stremio", () => ({
  buildEpisodeDeepLink: (id: string, s: number, e: number) => `stremio:///${id}/${s}/${e}`,
  setStayAwake: async () => undefined,
}))
vi.mock("@/lib/cinemeta", () => ({
  getSeriesMeta: async (imdbId: string) => ({ id: imdbId, name: imdbId }),
  episodesFromMeta: (meta: { id: string }) =>
    [1, 2, 3].map((n) => ({ id: `${meta.id}:1:${n}`, season: 1, episode: n, name: `Ep ${n}` })),
}))

// ---- Player double: stream resolution waits until the test releases it -----
type Pending = {
  key: string
  release: (ok?: boolean) => void
}
const pending: Pending[] = []
const launched: string[] = []

vi.mock("@/lib/player", () => ({
  streamKey: (id: string, s: number, e: number) => `${id}:${s}:${e}`,
  prepareTopStream: async () => null,
  playTopStream: async (
    imdbId: string,
    season: number,
    episode: number,
    opts?: { shouldLaunch?: () => boolean | Promise<boolean> },
  ) => {
    const key = `${imdbId}:${season}:${episode}`
    const ok = await new Promise<boolean>((resolve) => {
      pending.push({ key, release: (value = true) => resolve(value) })
    })
    if (!ok) return { ok: false, mock: false, detail: "No playable streams" }
    if (opts?.shouldLaunch && !(await opts.shouldLaunch())) {
      return { ok: false, mock: false, cancelled: true, detail: "Cancelled" }
    }
    launched.push(key)
    return { ok: true, mock: false, detail: `Playing ${key}` }
  },
}))

const orch = await import("@/lib/orchestrator")

async function flush() {
  // Let chained promises and the 400 ms skip timer settle.
  for (let i = 0; i < 5; i++) await Promise.resolve()
  await vi.advanceTimersByTimeAsync(500)
  for (let i = 0; i < 5; i++) await Promise.resolve()
}

async function waitForPending(count: number) {
  for (let i = 0; i < 50 && pending.length < count; i++) await flush()
  expect(pending.length).toBeGreaterThanOrEqual(count)
}

beforeEach(() => {
  vi.useFakeTimers()
  pending.length = 0
  launched.length = 0
  memStore = structuredClone({
    ...DEFAULT_STORE,
    policy: { ...DEFAULT_POLICY, stayAwake: false, mode: "continue-then-hop" },
    shows: [
      {
        id: "a",
        imdbId: "tt1",
        name: "Show A",
        runtimeMinutes: 24,
        enabled: true,
        weight: 1,
        episodeCount: 3,
        addedAt: "2026-01-01T00:00:00Z",
      },
    ],
  })
})

afterEach(async () => {
  await orch.stopTv()
  vi.useRealTimers()
})

describe("Stop while a stream is still resolving", () => {
  it("does not start mpv once the stream resolves", async () => {
    await orch.startTv()
    await waitForPending(1)

    await orch.stopTv()
    pending[0]!.release(true)
    await flush()

    expect(launched).toEqual([])
    expect(memStore.runtime.running).toBe(false)
  })

  it("does not turn TV mode back on when that stream fails", async () => {
    await orch.startTv()
    await waitForPending(1)

    await orch.stopTv()
    pending[0]!.release(false)
    await flush()
    await flush()

    expect(memStore.runtime.running).toBe(false)
    expect(pending.length).toBe(1) // no skip-ahead attempt was started
    expect(launched).toEqual([])
  })

  it("clears the 'Starting stream' message", async () => {
    await orch.startTv()
    await waitForPending(1)
    expect(memStore.runtime.lastError).toMatch(/^Starting stream/)

    await orch.stopTv()
    expect(memStore.runtime.lastError).toBeUndefined()
  })
})

describe("Next pressed while a stream is still resolving", () => {
  it("plays only the newest episode", async () => {
    await orch.startTv()
    await waitForPending(1)
    const first = pending[0]!

    await orch.advance("next")
    await waitForPending(2)
    const second = pending[1]!

    second.release(true)
    await flush()
    first.release(true) // the older request resolves last
    await flush()

    expect(launched).toEqual([second.key])
  })
})

describe("automatic advances after Stop", () => {
  it("ignores an mpv 'ended' callback", async () => {
    await orch.startTv()
    await waitForPending(1)
    pending[0]!.release(true)
    await flush()
    await orch.stopTv()

    await orch.advance("ended")
    await flush()

    expect(memStore.runtime.running).toBe(false)
    expect(pending.length).toBe(1)
  })

  it("still lets a manual Next restart TV mode", async () => {
    await orch.startTv()
    await waitForPending(1)
    await orch.stopTv()

    await orch.advance("next")
    await waitForPending(2)
    pending[1]!.release(true)
    await flush()

    expect(memStore.runtime.running).toBe(true)
    expect(launched).toEqual([pending[1]!.key])
  })
})

describe("a failure while TV mode is on", () => {
  it("still skips ahead to another episode", async () => {
    await orch.startTv()
    await waitForPending(1)
    pending[0]!.release(false)
    await waitForPending(2)

    expect(memStore.runtime.running).toBe(true)
  })
})
