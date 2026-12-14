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
// Never touch real processes (pkill mpv) from tests.
vi.mock("child_process", () => ({
  execFile: (_cmd: string, _args: string[], cb: (err: Error | null, out: string) => void) =>
    cb(null, ""),
}))
vi.mock("@/lib/stremio", () => ({
  buildEpisodeDeepLink: (id: string, s: number, e: number) => `stremio:///${id}/${s}/${e}`,
  setStayAwake: async () => undefined,
}))
// Set metaGate to a promise to hold episode loading until the test resolves it.
let metaGate: Promise<void> | null = null
vi.mock("@/lib/cinemeta", () => ({
  getSeriesMeta: async (imdbId: string) => {
    if (metaGate) await metaGate
    return { id: imdbId, name: imdbId }
  },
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
let playerRunning = false

vi.mock("@/lib/player", () => ({
  streamKey: (id: string, s: number, e: number) => `${id}:${s}:${e}`,
  prepareTopStream: async () => null,
  isPlayerRunning: async () => playerRunning,
  playTopStream: async (
    imdbId: string,
    season: number,
    episode: number,
    opts?: { mock?: boolean; shouldLaunch?: () => boolean | Promise<boolean> },
  ) => {
    const key = `${imdbId}:${season}:${episode}`
    const ok = await new Promise<boolean>((resolve) => {
      pending.push({ key, release: (value = true) => resolve(value) })
    })
    const mock = !!opts?.mock
    if (!ok) return { ok: false, mock, detail: "No playable streams" }
    if (opts?.shouldLaunch && !(await opts.shouldLaunch())) {
      return { ok: false, mock, cancelled: true, detail: "Cancelled" }
    }
    launched.push(key)
    return { ok: true, mock, detail: `Playing ${key}` }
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
  metaGate = null
  playerRunning = false
  orch.clearEpisodeCache()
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

describe("Stop while episodes are still loading", () => {
  it("doesn't start anything or turn TV mode back on", async () => {
    let open!: () => void
    metaGate = new Promise((resolve) => (open = resolve))
    const starting = orch.startTv()
    await flush()

    await orch.stopTv()
    open()
    await starting
    await flush()

    expect(memStore.runtime.running).toBe(false)
    expect(pending.length).toBe(0)
  })
})

describe("changes made while TV mode picks an episode", () => {
  it("keeps shelf and settings edits", async () => {
    let open!: () => void
    metaGate = new Promise((resolve) => (open = resolve))
    const starting = orch.startTv()
    await flush()

    // The user edits the shelf and a setting while episodes load.
    memStore.shows.push({ ...memStore.shows[0]!, id: "b", imdbId: "tt2", name: "Show B" })
    memStore.policy.bingeCount = 7

    open()
    await starting
    await waitForPending(1)

    expect(memStore.shows.map((s) => s.id)).toEqual(["a", "b"])
    expect(memStore.policy.bingeCount).toBe(7)
    expect(memStore.runtime.running).toBe(true)
  })
})

describe("fallback timer", () => {
  it("waits while mpv is still open, then moves on once it closes", async () => {
    await orch.startTv()
    await waitForPending(1)
    pending[0]!.release(true)
    await flush()
    playerRunning = true // e.g. paused, or the stream took a while to start

    await vi.advanceTimersByTimeAsync(40 * 60_000) // well past the 24 min runtime
    await flush()
    expect(pending.length).toBe(1)

    playerRunning = false // mpv closed but its "ended" call never arrived
    await vi.advanceTimersByTimeAsync(61_000)
    await waitForPending(2)
  })

  it("counts the runtime from when mpv actually starts", async () => {
    await orch.startTv()
    await waitForPending(1)
    await vi.advanceTimersByTimeAsync(3 * 60_000) // slow stream resolution
    const releasedAt = Date.now()
    pending[0]!.release(true)
    await flush()

    const advanceAt = new Date(memStore.runtime.nowPlaying!.advanceAt).getTime()
    expect(advanceAt - releasedAt).toBeGreaterThanOrEqual(24 * 60_000)
  })

  it("still advances in mock mode without waiting for mpv", async () => {
    memStore.policy.mockLaunch = true
    playerRunning = true
    await orch.startTv()
    await waitForPending(1)
    pending[0]!.release(true)
    await flush()

    await vi.advanceTimersByTimeAsync(25 * 60_000)
    await waitForPending(2)
  })
})

describe("Sleep timer", () => {
  async function startPlaying() {
    await orch.startTv()
    await waitForPending(1)
    pending[0]!.release(true)
    await flush()
    expect(launched).toHaveLength(1)
  }

  it("stops when the episode ends instead of moving on", async () => {
    await startPlaying()
    await orch.setSleepTimer("episode")
    await orch.advance("ended")
    await flush()

    expect(memStore.runtime.running).toBe(false)
    expect(memStore.runtime.notice).toBe("Stopped by the sleep timer")
    expect(memStore.runtime.sleep).toBeUndefined()
    expect(pending).toHaveLength(1)
  })

  it("still lets Next move on by hand", async () => {
    await startPlaying()
    await orch.setSleepTimer("episode")
    await orch.advance("next")
    await waitForPending(2)
    expect(memStore.runtime.running).toBe(true)
  })

  it("stops after the chosen minutes, mid-episode", async () => {
    await startPlaying()
    await orch.setSleepTimer(10)
    expect(memStore.runtime.sleep?.at).toBeDefined()

    await vi.advanceTimersByTimeAsync(9 * 60_000)
    expect(memStore.runtime.running).toBe(true)
    await vi.advanceTimersByTimeAsync(60_000)
    await flush()
    expect(memStore.runtime.running).toBe(false)
    expect(memStore.runtime.notice).toBe("Stopped by the sleep timer")
  })

  it("turns off", async () => {
    await startPlaying()
    await orch.setSleepTimer(10)
    await orch.setSleepTimer(null)
    await vi.advanceTimersByTimeAsync(11 * 60_000)
    expect(memStore.runtime.running).toBe(true)
  })

  it("rejects silly lengths", async () => {
    await expect(orch.setSleepTimer(0)).rejects.toThrow(/between/)
    await expect(orch.setSleepTimer(100_000)).rejects.toThrow(/between/)
  })

  it("stops on the next status check if the time passed during a restart", async () => {
    await startPlaying()
    memStore.runtime.sleep = { at: new Date(Date.now() - 1000).toISOString() }
    await orch.getStatus()
    expect(memStore.runtime.running).toBe(false)
  })

  it("a new session clears the old notice and an expired timer", async () => {
    memStore.runtime.notice = "Stopped by the sleep timer"
    memStore.runtime.sleep = { at: new Date(Date.now() - 1000).toISOString() }
    await orch.startTv()
    expect(memStore.runtime.notice).toBeUndefined()
    expect(memStore.runtime.sleep).toBeUndefined()
  })
})
