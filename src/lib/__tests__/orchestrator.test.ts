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
// What mpv reports when asked for its position (null: no mpv).
let playbackState: { paused: boolean; position: number | null; duration: number | null; volume: number | null } | null = null
vi.mock("@/lib/mpv-ipc", () => ({ getPlaybackState: async () => playbackState }))
// Never touch real processes (pkill mpv) from tests.
vi.mock("child_process", () => ({
  execFile: (_cmd: string, _args: string[], cb: (err: Error | null, out: string) => void) =>
    cb(null, ""),
}))
const stayAwakeCalls: boolean[] = []
vi.mock("@/lib/stremio", () => ({
  buildEpisodeDeepLink: (id: string, s: number, e: number) => `stremio:///${id}/${s}/${e}`,
  setStayAwake: async (on: boolean) => {
    stayAwakeCalls.push(on)
  },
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
const startOffsets: number[] = []
let playerRunning = false

vi.mock("@/lib/player", () => ({
  streamKey: (id: string, s: number, e: number) => `${id}:${s}:${e}`,
  prepareTopStream: async () => null,
  isPlayerRunning: async () => playerRunning,
  stopPlayer: async () => undefined,
  playTopStream: async (
    imdbId: string,
    season: number,
    episode: number,
    opts?: {
      mock?: boolean
      shouldLaunch?: () => boolean | Promise<boolean>
      startAtSec?: number
    },
  ) => {
    const key = `${imdbId}:${season}:${episode}`
    startOffsets.push(opts?.startAtSec ?? 0)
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
  startOffsets.length = 0
  stayAwakeCalls.length = 0
  playbackState = null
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
  vi.restoreAllMocks()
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

describe("Resume", () => {
  async function startPlaying() {
    const before = pending.length
    await orch.startTv()
    await waitForPending(before + 1)
    pending.at(-1)!.release(true)
    await flush()
  }

  it("picks up the same episode where Stop left it", async () => {
    await startPlaying()
    const first = memStore.runtime.nowPlaying!
    playbackState = { paused: false, position: 600, duration: 1440, volume: 100 }
    await orch.stopTv()

    expect(memStore.runtime.resume).toMatchObject({ episodeId: first.episodeId, positionSec: 595 })
    expect(memStore.runtime.notice).toMatch(/S1E\d at 9:55/)

    playbackState = null
    await startPlaying()
    expect(memStore.runtime.nowPlaying?.episodeId).toBe(first.episodeId)
    expect(memStore.runtime.nowPlaying?.resumedFromSec).toBe(595)
    expect(startOffsets.at(-1)).toBe(595)
    expect(memStore.runtime.resume).toBeUndefined()
    // Only the rest of the episode is waited for: 24 min minus 595 s.
    const left = Date.parse(memStore.runtime.nowPlaying!.advanceAt) - Date.now()
    expect(Math.round(left / 1000)).toBe(24 * 60 - 595)
  })

  it("doesn't save a point in the first minute or the last two", async () => {
    await startPlaying()
    playbackState = { paused: false, position: 30, duration: 1440, volume: 100 }
    await orch.stopTv()
    expect(memStore.runtime.resume).toBeUndefined()

    await startPlaying()
    playbackState = { paused: false, position: 1400, duration: 1440, volume: 100 }
    await orch.stopTv()
    expect(memStore.runtime.resume).toBeUndefined()
  })

  it("drops a resume point that is days old", async () => {
    memStore.runtime.resume = {
      showId: "a",
      episodeId: "tt1:1:3",
      season: 1,
      episode: 3,
      episodeName: "Ep 3",
      positionSec: 500,
      savedAt: new Date(Date.now() - 4 * 24 * 60 * 60_000).toISOString(),
    }
    await startPlaying()
    expect(memStore.runtime.nowPlaying?.resumedFromSec).toBeUndefined()
    expect(startOffsets.at(-1)).toBe(0)
  })

  it("ignores a resume point for a show that was turned off", async () => {
    memStore.shows.push({ ...memStore.shows[0]!, id: "b", imdbId: "tt2", name: "Show B", enabled: false })
    memStore.runtime.resume = {
      showId: "b",
      episodeId: "tt2:1:2",
      season: 1,
      episode: 2,
      episodeName: "Ep 2",
      positionSec: 500,
      savedAt: new Date().toISOString(),
    }
    await startPlaying()
    expect(memStore.runtime.nowPlaying?.showId).toBe("a")
  })
})

describe("Giving up after many failed streams", () => {
  it("turns TV mode off and lets the laptop sleep again", async () => {
    memStore.policy.stayAwake = true
    await orch.startTv()
    for (let i = 0; i < 9; i++) {
      await waitForPending(i + 1)
      pending[i]!.release(false)
      await flush()
    }
    await flush()

    expect(memStore.runtime.running).toBe(false)
    expect(memStore.runtime.lastError).toContain("gave up after 9 skips")
    expect(stayAwakeCalls.at(-1)).toBe(false)
    // Nothing keeps trying after giving up.
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(pending.length).toBe(9)
  })
})

describe("A show prepared ahead of time", () => {
  it("is not played once it has been turned off on the shelf", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0)
    memStore.shows.push({ ...memStore.shows[0]!, id: "b", imdbId: "tt2", name: "Show B" })
    await orch.startTv()
    await waitForPending(1)
    expect(pending[0]!.key).toBe("tt1:1:1")
    pending[0]!.release(true)
    await flush()
    // Let the next-show prefetch run (it starts 8 s in) and pick Show B.
    await vi.advanceTimersByTimeAsync(10_000)
    for (let i = 0; i < 5; i++) await flush()

    memStore.shows = memStore.shows.map((s) => (s.id === "b" ? { ...s, enabled: false } : s))
    await orch.advance("skip-show")
    await waitForPending(2)

    expect(pending[1]!.key.startsWith("tt1:")).toBe(true)
  })
})

describe("Closing the player window", () => {
  it("stops TV mode and remembers the spot instead of playing the next episode", async () => {
    await orch.startTv()
    await waitForPending(1)
    pending[0]!.release(true)
    await flush()

    await orch.playerClosed({ position: 600, duration: 1400 })
    await flush()

    expect(memStore.runtime.running).toBe(false)
    expect(memStore.runtime.resume?.positionSec).toBe(595)
    expect(memStore.runtime.notice).toContain("player was closed")
    expect(pending.length).toBe(1)
  })

  it("does nothing when TV mode is already off", async () => {
    await orch.playerClosed({ position: 600, duration: 1400 })
    expect(memStore.runtime.running).toBe(false)
    expect(memStore.runtime.notice).toBeUndefined()
    expect(memStore.runtime.resume).toBeUndefined()
  })
})
