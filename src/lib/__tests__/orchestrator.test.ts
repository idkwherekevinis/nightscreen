import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { DEFAULT_POLICY, DEFAULT_STORE, type AppStore } from "@/lib/types"

// ---- In-memory store -------------------------------------------------------
let memStore: AppStore
// Runs once, just before the next store update: something else changing the
// store in the gap between a read and an update.
let beforeNextUpdate: (() => void) | null = null
vi.mock("@/lib/store", () => ({
  readStore: async () => structuredClone(memStore),
  writeStore: async (s: AppStore) => {
    memStore = structuredClone(s)
  },
  updateStore: async (mutator: (s: AppStore) => AppStore | void) => {
    const hook = beforeNextUpdate
    beforeNextUpdate = null
    hook?.()
    const current = structuredClone(memStore)
    const next = mutator(current) ?? current
    memStore = structuredClone(next)
    return structuredClone(next)
  },
}))

vi.mock("@/lib/log", () => ({ logEvent: () => undefined }))
// What mpv reports when asked for its position (null: no mpv).
let playbackState: { paused: boolean; position: number | null; duration: number | null; volume: number | null } | null = null
// What was put on mpv's screen with show-text.
const osd: string[] = []
// What mpv says about its buffer and the file it opened (null: no mpv).
let streamHealth: { pausedForCache: boolean; path: string | null } | null = null
vi.mock("@/lib/mpv-ipc", () => ({
  getPlaybackState: async () => playbackState,
  getStreamHealth: async () => streamHealth,
  showText: async (text: string) => {
    osd.push(text)
  },
}))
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
// Set metaGate to a promise to hold episode loading until the test resolves it
// (only for the ids in metaGateIds, when that is set).
let metaGate: Promise<void> | null = null
let metaGateIds: string[] | null = null
// Cinemeta failing (down, or timing out).
let metaFail = false
// Episodes per season (default 3) and seasons (default 1) per show.
const episodeCounts: Record<string, number> = {}
const seasonCounts: Record<string, number> = {}
vi.mock("@/lib/cinemeta", () => ({
  getSeriesMeta: async (imdbId: string) => {
    if (metaGate && (!metaGateIds || metaGateIds.includes(imdbId))) await metaGate
    if (metaFail) throw new Error("Cinemeta meta failed")
    return { id: imdbId, name: imdbId }
  },
  episodesFromMeta: (meta: { id: string }) =>
    Array.from({ length: seasonCounts[meta.id] ?? 1 }, (_, s) => s + 1).flatMap((season) =>
      Array.from({ length: episodeCounts[meta.id] ?? 3 }, (_, i) => i + 1).map((n) => ({
        id: `${meta.id}:${season}:${n}`,
        season,
        episode: n,
        name: `Ep ${n}`,
      })),
    ),
}))

// Episodes the filler/recap lookup reports as skippable ("season:episode").
let skippableKeys = new Set<string>()
const skippableCalls: { imdbId: string; opts: unknown }[] = []
vi.mock("@/lib/jikan", () => ({
  episodeKey: (season: number, episode: number) => `${season}:${episode}`,
  skippableEpisodes: async (imdbId: string, _eps: unknown, opts: unknown) => {
    skippableCalls.push({ imdbId, opts })
    return new Set(skippableKeys)
  },
}))

// Discord presence updates (null: cleared).
const presenceCalls: unknown[] = []
vi.mock("@/lib/discord", () => ({
  setPresence: (np: unknown) => {
    presenceCalls.push(np)
  },
  stopPresence: () => undefined,
}))

// ---- Player double: stream resolution waits until the test releases it -----
type Pending = {
  key: string
  release: (ok?: boolean) => void
}
const pending: Pending[] = []
const launched: string[] = []
const startOffsets: number[] = []
// The launch id each playTopStream call was given.
const launchIds: (string | undefined)[] = []
let playerRunning = false
// Options each playTopStream call was given, and the skips the next launch reports.
const playOpts: Record<string, unknown>[] = []
let launchSkips: { kind: "op" | "ed" | "recap"; start: number; end: number }[] | undefined

// Whether Stremio's streaming server answers.
let serverUp = true
// A failed launch reports the streaming server as too busy (every create timed out).
let launchBusy = false
vi.mock("@/lib/player", () => ({
  streamServerUp: async () => serverUp,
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
      launchId?: string
    },
  ) => {
    const key = `${imdbId}:${season}:${episode}`
    playOpts.push({ ...opts })
    startOffsets.push(opts?.startAtSec ?? 0)
    launchIds.push(opts?.launchId)
    const ok = await new Promise<boolean>((resolve) => {
      pending.push({ key, release: (value = true) => resolve(value) })
    })
    const mock = !!opts?.mock
    if (!ok && launchBusy) return { ok: false, mock, serverBusy: true, detail: "Stremio's streaming server is taking too long to open torrents" }
    if (!ok) return { ok: false, mock, detail: "No playable streams" }
    if (opts?.shouldLaunch && !(await opts.shouldLaunch())) {
      return { ok: false, mock, cancelled: true, detail: "Cancelled" }
    }
    launched.push(key)
    return { ok: true, mock, detail: `Playing ${key}`, ...(launchSkips ? { skips: launchSkips } : {}) }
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
  beforeNextUpdate = null
  metaGate = null
  metaGateIds = null
  metaFail = false
  for (const key of Object.keys(episodeCounts)) delete episodeCounts[key]
  for (const key of Object.keys(seasonCounts)) delete seasonCounts[key]
  osd.length = 0
  presenceCalls.length = 0
  playOpts.length = 0
  launchSkips = undefined
  launchIds.length = 0
  playerRunning = false
  orch.clearEpisodeCache()
  pending.length = 0
  launched.length = 0
  startOffsets.length = 0
  stayAwakeCalls.length = 0
  playbackState = null
  streamHealth = null
  serverUp = true
  launchBusy = false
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

it("plays a shelf insertion in batch order, then promotes the channel's reserve", async () => {
  memStore.shows.push({ ...memStore.shows[0], id: "b", imdbId: "tt2" })
  memStore.channels = [{ id: "ch", name: "A", showIds: ["a"] }]
  memStore.runtime.activeChannelId = "ch"
  memStore.lineups = [{
    channelId: "ch", revision: 1, updatedAt: new Date().toISOString(),
    entries: [{
      id: "first", showId: "b", kind: "series", season: 1, source: "shelf", status: "queued",
      episodeIds: ["tt2:1:3", "tt2:1:1"], startEpisode: 3, endEpisode: 1, durationMinutes: 48,
    }],
    reserve: [{
      id: "second", showId: "a", kind: "series", season: 1, source: "channel", status: "queued",
      episodeIds: ["tt1:1:2"], startEpisode: 2, endEpisode: 2, durationMinutes: 24,
    }],
  }]
  expect((await orch.startTv()).runtime.nowPlaying?.episodeId).toBe("tt2:1:3")
  expect((await orch.advance("ended")).runtime.nowPlaying?.episodeId).toBe("tt2:1:1")
  const next = await orch.advance("ended")
  expect(next.runtime.nowPlaying?.episodeId).toBe("tt1:1:2")
  expect(next.lineups?.[0].entries).toMatchObject([{ id: "second", status: "playing" }])
  expect(next.lineups?.[0].reserve).toEqual([])
  expect((await orch.stopTv()).lineups?.[0].entries[0].status).toBe("queued")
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
    // A neutral note while the stream resolves, not a warning.
    expect(memStore.runtime.notice).toMatch(/^Starting stream/)
    expect(memStore.runtime.lastError).toBeUndefined()

    await orch.stopTv()
    expect(memStore.runtime.notice ?? "").not.toMatch(/Starting stream/)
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

  it("stops at startup if the time passed during a restart", async () => {
    await startPlaying()
    memStore.runtime.sleep = { at: new Date(Date.now() - 1000).toISOString() }
    await orch.initOrchestrator()
    expect(memStore.runtime.running).toBe(false)
  })

  it("a new session clears the old notice and an expired timer", async () => {
    memStore.runtime.notice = "Stopped by the sleep timer"
    memStore.runtime.sleep = { at: new Date(Date.now() - 1000).toISOString() }
    await orch.startTv()
    expect(memStore.runtime.notice).not.toBe("Stopped by the sleep timer")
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
      label: "S1E3",
      positionSec: 500,
      savedAt: new Date(Date.now() - 4 * 24 * 60 * 60_000).toISOString(),
    }
    await startPlaying()
    expect(memStore.runtime.nowPlaying?.resumedFromSec).toBeUndefined()
    expect(startOffsets.at(-1)).toBe(0)
  })

  it("starts afresh when the saved episode was excluded since", async () => {
    memStore.shows[0]!.excludedEpisodes = ["tt1:1:3"]
    memStore.runtime.resume = {
      showId: "a",
      episodeId: "tt1:1:3",
      season: 1,
      episode: 3,
      episodeName: "Ep 3",
      label: "S1E3",
      positionSec: 500,
      savedAt: new Date().toISOString(),
    }
    await startPlaying()
    expect(memStore.runtime.nowPlaying?.episodeId).not.toBe("tt1:1:3")
    expect(memStore.runtime.nowPlaying?.resumedFromSec).toBeUndefined()
    expect(startOffsets.at(-1)).toBe(0)
  })

  it("starts afresh when the saved episode's season is no longer chosen", async () => {
    seasonCounts.tt1 = 2
    memStore.shows[0]!.fromSeason = 2
    memStore.runtime.resume = {
      showId: "a",
      episodeId: "tt1:1:2",
      season: 1,
      episode: 2,
      episodeName: "Ep 2",
      label: "S1E2",
      positionSec: 500,
      savedAt: new Date().toISOString(),
    }
    await startPlaying()
    expect(memStore.runtime.nowPlaying?.season).toBe(2)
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
      label: "S1E2",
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

// ---- Regression tests for the playback-core fixes ---------------------------

function addShow(id: string, imdbId: string, extra: Partial<AppStore["shows"][number]> = {}) {
  memStore.shows.push({ ...memStore.shows[0]!, id, imdbId, name: `Show ${id.toUpperCase()}`, ...extra })
}

/** Start TV mode and let the first stream open. */
async function startAndPlay() {
  const before = pending.length
  await orch.startTv()
  await waitForPending(before + 1)
  pending.at(-1)!.release(true)
  await flush()
}

describe("A film or one-episode show", () => {
  it("plays once, then hops, instead of repeating for the whole binge", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0)
    memStore.shows = [{ ...memStore.shows[0]!, id: "m", imdbId: "tt9", name: "Film", kind: "movie" }]
    addShow("a", "tt1")
    memStore.policy.bingeCount = 3
    await startAndPlay()
    expect(pending[0]!.key).toBe("tt9:1:1")
    expect(memStore.runtime.bingeRemaining).toBe(0)

    await orch.advance("ended")
    await waitForPending(2)
    expect(pending[1]!.key.startsWith("tt1:")).toBe(true)
  })

  it("treats a series with a single episode the same way", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0)
    episodeCounts.tt1 = 1
    addShow("b", "tt2")
    memStore.policy.bingeCount = 3
    await startAndPlay()
    expect(pending[0]!.key).toBe("tt1:1:1")

    await orch.advance("ended")
    await waitForPending(2)
    expect(pending[1]!.key.startsWith("tt2:")).toBe(true)
  })

  it("random mode never picks the episode that was just on while there's another", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0)
    memStore.policy.mode = "random-episode"
    await startAndPlay()
    expect(pending[0]!.key).toBe("tt1:1:1")

    await orch.advance("ended")
    await waitForPending(2)
    expect(pending[1]!.key).not.toBe("tt1:1:1")
  })
})

describe("An automatic advance that can't pick an episode", () => {
  async function failNextAdvance() {
    await startAndPlay()
    orch.clearEpisodeCache()
    metaFail = true
    await orch.advance("ended")
    await flush()
  }

  it("tries again later instead of leaving TV mode on with nothing playing", async () => {
    await failNextAdvance()
    expect(memStore.runtime.running).toBe(true)
    expect(memStore.runtime.lastError).toMatch(/trying again in 30 s/)
    expect(pending).toHaveLength(1)

    metaFail = false
    await vi.advanceTimersByTimeAsync(30_000)
    await waitForPending(2)
    expect(memStore.runtime.running).toBe(true)
  })

  it("backs off, then turns TV mode off properly", async () => {
    memStore.policy.stayAwake = true
    await failNextAdvance()
    await vi.advanceTimersByTimeAsync(30_000)
    await flush()
    expect(memStore.runtime.lastError).toMatch(/trying again in 2 min/)
    await vi.advanceTimersByTimeAsync(2 * 60_000)
    await flush()
    expect(memStore.runtime.lastError).toMatch(/trying again in 5 min/)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    await flush()

    expect(memStore.runtime.running).toBe(false)
    expect(memStore.runtime.lastError).toMatch(/gave up/)
    expect(stayAwakeCalls.at(-1)).toBe(false)
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(pending).toHaveLength(1)
  })
})

describe("Picking a show", () => {
  it("passes over a show with no episodes for another one", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0)
    episodeCounts.tt1 = 0
    addShow("b", "tt2")
    await orch.startTv()
    await waitForPending(1)
    expect(pending[0]!.key.startsWith("tt2:")).toBe(true)
  })

  it("asks for a show to be turned on only when none is", async () => {
    memStore.shows[0]!.enabled = false
    await orch.startTv()
    expect(memStore.runtime.lastError).toBe("Turn on at least one show on your shelf first.")
    expect(memStore.runtime.running).toBe(false)
  })

  it("says so when the shows are on but none has episodes", async () => {
    episodeCounts.tt1 = 0
    await orch.startTv()
    expect(memStore.runtime.lastError).toMatch(/has episodes to play/)
  })

  it("shows Cinemeta's error when that is what failed", async () => {
    metaFail = true
    await orch.startTv()
    expect(memStore.runtime.lastError).toMatch(/Cinemeta/)
  })
})

describe("A slow pick that a newer action replaced", () => {
  it("doesn't take over the live episode's timer", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0)
    addShow("b", "tt2")
    await startAndPlay() // Show A, binge still running

    orch.clearEpisodeCache()
    let open!: () => void
    metaGate = new Promise((resolve) => (open = resolve))
    metaGateIds = ["tt1"]
    const slow = orch.advance("next") // stays with Show A; held at episode loading
    await flush()

    await orch.advance("skip-show") // Show B, not held
    await waitForPending(2)
    pending[1]!.release(true)
    await flush()

    open() // the stale pick finishes last
    await slow
    await flush()

    await vi.advanceTimersByTimeAsync(25 * 60_000)
    await waitForPending(3)
  })
})

describe("Exit reports from mpv", () => {
  it("skips ahead right away when mpv couldn't open the stream", async () => {
    await startAndPlay()
    await orch.playerFailed(launchIds[0], 2)
    await waitForPending(2)
    expect(memStore.runtime.running).toBe(true)
    expect(memStore.runtime.recentLaunches.some((l) => /couldn't play/.test(l.detail ?? ""))).toBe(true)
  })

  it("gives up when mpv keeps failing on every stream", async () => {
    await startAndPlay()
    for (let i = 1; i <= 9; i++) {
      await orch.playerFailed(launchIds.at(-1), 2)
      await flush()
      if (!memStore.runtime.running) break
      await waitForPending(i + 1)
      pending.at(-1)!.release(true)
      await flush()
    }
    expect(memStore.runtime.running).toBe(false)
    expect(memStore.runtime.lastError).toMatch(/gave up/)
  })

  it("ignores the old mpv ending on its own while Next resolves the new stream", async () => {
    await startAndPlay()
    const oldLaunch = launchIds[0]
    await orch.advance("next")
    await waitForPending(2)
    expect(memStore.runtime.nowPlaying?.launchId).not.toBe(oldLaunch)

    await orch.playerEnded(oldLaunch)
    await orch.playerFailed(oldLaunch, 2)
    await flush()
    expect(pending).toHaveLength(2)
    await orch.playerClosed({ position: 600, duration: 1400 }, oldLaunch)
    expect(memStore.runtime.running).toBe(true)
  })

  it("still trusts a report without a launch id (older wrapper script)", async () => {
    await startAndPlay()
    await orch.playerEnded(undefined)
    await waitForPending(2)
  })

  it("doesn't save the old episode's spot under the new one on Stop during Next", async () => {
    await startAndPlay()
    await orch.advance("next")
    await waitForPending(2)
    // mpv still shows the previous episode, 10 minutes in.
    playbackState = { paused: false, position: 600, duration: 1440, volume: 100 }
    await orch.stopTv()
    expect(memStore.runtime.resume).toBeUndefined()
  })
})

describe("The 90-minute cap past the expected end", () => {
  it("waits for a paused mpv instead of skipping its episode", async () => {
    await startAndPlay()
    playerRunning = true
    playbackState = { paused: true, position: 700, duration: 1440, volume: 100 }
    await vi.advanceTimersByTimeAsync(24 * 60_000 + 95 * 60_000)
    await flush()
    expect(pending).toHaveLength(1)

    playerRunning = false
    playbackState = null
    await vi.advanceTimersByTimeAsync(61_000)
    await waitForPending(2)
  })

  it("moves on once mpv is stuck at the same spot", async () => {
    await startAndPlay()
    playerRunning = true
    playbackState = { paused: false, position: 1440, duration: 1440, volume: 100 }
    await vi.advanceTimersByTimeAsync(24 * 60_000 + 92 * 60_000)
    await waitForPending(2)
  })
})

describe("A server restart while TV mode runs", () => {
  it("sets the advance timer and stay-awake up again at startup", async () => {
    memStore.policy.stayAwake = true
    await startAndPlay()
    // A new server process: no timers, fresh in-memory state.
    const g = globalThis as { __nightscreenOrch?: unknown }
    const old = g.__nightscreenOrch as { timer: ReturnType<typeof setTimeout> | null }
    if (old.timer) clearTimeout(old.timer)
    delete g.__nightscreenOrch
    stayAwakeCalls.length = 0

    await orch.initOrchestrator()
    expect(stayAwakeCalls).toEqual([true])
    await vi.advanceTimersByTimeAsync(25 * 60_000)
    await waitForPending(2)
  })
})

describe("Continue mode", () => {
  it("carries on after a saved episode that is no longer in the list", async () => {
    // S1E2 under an id the episode list no longer uses.
    memStore.progress.a = "old-id:1:2"
    await orch.startTv()
    await waitForPending(1)
    expect(pending[0]!.key).toBe("tt1:1:3")
  })
})

describe("Late writes after Stop", () => {
  it("a failed Start doesn't overwrite the panel after Stop", async () => {
    let open!: () => void
    metaGate = new Promise((resolve) => (open = resolve))
    metaFail = true
    const starting = orch.startTv()
    await flush()
    await orch.stopTv()
    open()
    await starting
    await flush()
    expect(memStore.runtime.lastError).toBeUndefined()
    expect(memStore.runtime.running).toBe(false)
  })
})

describe("Replay", () => {
  it("gives the new launch its own id", async () => {
    await startAndPlay()
    const first = memStore.runtime.nowPlaying!.launchId
    await orch.replayCurrent()
    await waitForPending(2)
    expect(memStore.runtime.nowPlaying!.launchId).not.toBe(first)
    expect(launchIds.at(-1)).toBe(memStore.runtime.nowPlaying!.launchId)
  })
})

describe("Smart shuffle", () => {
  it("records an episode in the play history only once it really starts", async () => {
    await orch.startTv()
    await waitForPending(1)
    expect(memStore.history?.a ?? {}).toEqual({})

    pending[0]!.release(true)
    await flush()
    expect(Object.keys(memStore.history!.a!)).toEqual([pending[0]!.key])
    expect(memStore.runtime.nowPlaying!.playedBefore).toBeNull()
  })

  it("doesn't record a stream that failed to open", async () => {
    await orch.startTv()
    await waitForPending(1)
    pending[0]!.release(false)
    await flush()
    expect(memStore.history?.a?.[pending[0]!.key]).toBeUndefined()
  })

  it("forgets an episode that mpv couldn't open", async () => {
    await startAndPlay()
    expect(memStore.history!.a).toHaveProperty("tt1:1:1")
    await orch.playerFailed(launchIds[0], 2)
    expect(memStore.history!.a).not.toHaveProperty("tt1:1:1")
  })

  it("favours an episode that hasn't played lately", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.5)
    memStore.policy.mode = "random-episode"
    episodeCounts.tt1 = 4
    const now = Date.now()
    memStore.history = {
      a: { "tt1:1:1": now - 60_000, "tt1:1:2": now - 120_000, "tt1:1:3": now - 180_000 },
    }
    await orch.startTv()
    await waitForPending(1)
    expect(pending[0]!.key).toBe("tt1:1:4")
  })

  it("hops away from the show that just played while another is on", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0)
    memStore.policy.mode = "random-episode"
    memStore.policy.bingeCount = 1
    addShow("b", "tt2")
    await startAndPlay()
    expect(pending[0]!.key.startsWith("tt1:")).toBe(true)

    await orch.advance("ended")
    await waitForPending(2)
    expect(pending[1]!.key.startsWith("tt2:")).toBe(true)
    pending[1]!.release(true)
    await flush()

    await orch.advance("ended")
    await waitForPending(3)
    expect(pending[2]!.key.startsWith("tt1:")).toBe(true)
  })
})

describe("Per-show settings", () => {
  it("plays only the seasons chosen for the show", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.99)
    memStore.policy.mode = "random-episode"
    seasonCounts.tt1 = 3
    memStore.shows[0]!.fromSeason = 2
    memStore.shows[0]!.toSeason = 2
    await orch.startTv()
    await waitForPending(1)
    expect(pending[0]!.key.startsWith("tt1:2:")).toBe(true)
  })

  it("plays a show in order when set, even with random episodes in Behavior", async () => {
    memStore.policy.mode = "random-episode"
    memStore.shows[0]!.order = "inOrder"
    memStore.progress.a = "tt1:1:1"
    await orch.startTv()
    await waitForPending(1)
    expect(pending[0]!.key).toBe("tt1:1:2")
  })

  it("shuffles a show set to random even when Behavior plays in order", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.99)
    memStore.shows[0]!.order = "random"
    memStore.progress.a = "tt1:1:1"
    await orch.startTv()
    await waitForPending(1)
    expect(pending[0]!.key).toBe("tt1:1:3")
  })

  it("binges as many episodes as the show says", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0)
    memStore.policy.bingeCount = 3
    memStore.shows[0]!.bingeCount = 1
    addShow("b", "tt2", { bingeCount: undefined })
    await startAndPlay()
    expect(pending[0]!.key.startsWith("tt1:")).toBe(true)
    expect(memStore.runtime.bingeRemaining).toBe(0)

    await orch.advance("ended")
    await waitForPending(2)
    expect(pending[1]!.key.startsWith("tt2:")).toBe(true)
    expect(memStore.runtime.bingeRemaining).toBe(2)
  })

  it("never picks an excluded episode", async () => {
    memStore.shows[0]!.excludedEpisodes = ["tt1:1:1", "tt1:1:2"]
    await orch.startTv()
    await waitForPending(1)
    expect(pending[0]!.key).toBe("tt1:1:3")
  })

  it("passes over a show whose settings leave nothing to play", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0)
    memStore.shows[0]!.seasons = [7]
    addShow("b", "tt2", { seasons: undefined })
    await orch.startTv()
    await waitForPending(1)
    expect(pending[0]!.key.startsWith("tt2:")).toBe(true)
  })
})

describe("Not this one", () => {
  it("skip plays something else and doesn't count the episode as watched", async () => {
    memStore.history = { a: { "tt1:1:1": 1000 } }
    await startAndPlay()
    expect(pending[0]!.key).toBe("tt1:1:1")
    expect(memStore.history!.a!["tt1:1:1"]).toBeGreaterThan(1000)

    await orch.notThisOne("skip", "tt1:1:1")
    await waitForPending(2)
    expect(pending[1]!.key).toBe("tt1:1:2")
    expect(memStore.history!.a!["tt1:1:1"]).toBe(1000)
    expect(memStore.shows[0]!.excludedEpisodes).toBeUndefined()
  })

  it("skip forgets an episode that had never played before", async () => {
    await startAndPlay()
    await orch.notThisOne("skip")
    await waitForPending(2)
    expect(memStore.history!.a).not.toHaveProperty("tt1:1:1")
  })

  it("never excludes the episode and moves on", async () => {
    await startAndPlay()
    await orch.notThisOne("never", "tt1:1:1")
    await waitForPending(2)
    expect(memStore.shows[0]!.excludedEpisodes).toEqual(["tt1:1:1"])
    expect(pending[1]!.key).toBe("tt1:1:2")
  })

  it("changes nothing when the episode it names is no longer on", async () => {
    await startAndPlay()
    await expect(orch.notThisOne("never", "tt1:1:3")).rejects.toBeInstanceOf(orch.NotPlayingError)
    expect(memStore.shows[0]!.excludedEpisodes).toBeUndefined()
    expect(pending).toHaveLength(1)
  })

  it("drop show turns the show off and hops to another", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0)
    addShow("b", "tt2")
    await startAndPlay()
    expect(pending[0]!.key.startsWith("tt1:")).toBe(true)

    await orch.notThisOne("drop-show")
    await waitForPending(2)
    expect(memStore.shows[0]!.enabled).toBe(false)
    expect(pending[1]!.key.startsWith("tt2:")).toBe(true)
  })

  it("drop show stops TV mode when no other show is on", async () => {
    await startAndPlay()
    await orch.notThisOne("drop-show")
    expect(memStore.runtime.running).toBe(false)
    expect(memStore.runtime.notice).toMatch(/Turned off Show A/)
    expect(memStore.runtime.resume).toBeUndefined()
  })

  it("changes nothing when the episode moves on between the check and the save", async () => {
    await startAndPlay()
    // Another advance lands in the gap: the episode on screen is a new one.
    beforeNextUpdate = () => {
      memStore.runtime.nowPlaying = { ...memStore.runtime.nowPlaying!, episodeId: "tt1:1:2", launchId: "newer" }
    }
    await expect(orch.notThisOne("drop-show", "tt1:1:1")).rejects.toBeInstanceOf(orch.NotPlayingError)
    expect(memStore.shows[0]!.enabled).toBe(true)
    expect(memStore.runtime.running).toBe(true)
  })

  it("a refused skip doesn't move on", async () => {
    await startAndPlay()
    beforeNextUpdate = () => {
      memStore.runtime.nowPlaying = { ...memStore.runtime.nowPlaying!, episodeId: "tt1:1:2", launchId: "newer" }
    }
    await expect(orch.notThisOne("skip", "tt1:1:1")).rejects.toBeInstanceOf(orch.NotPlayingError)
    await flush()
    expect(pending).toHaveLength(1)
  })

  it("is refused for an older launch of the same episode (reopened in mpv)", async () => {
    await startAndPlay()
    const oldLaunch = memStore.runtime.nowPlaying!.launchId
    await orch.replayCurrent()
    await expect(orch.notThisOne("never", "tt1:1:1", oldLaunch)).rejects.toBeInstanceOf(orch.NotPlayingError)
    expect(memStore.shows[0]!.excludedEpisodes).toBeUndefined()

    await orch.notThisOne("never", "tt1:1:1", memStore.runtime.nowPlaying!.launchId)
    expect(memStore.shows[0]!.excludedEpisodes).toEqual(["tt1:1:1"])
  })

  it("drop show stops TV mode when no other show has anything to play", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0)
    addShow("b", "tt2", { seasons: [7] })
    await startAndPlay()
    expect(memStore.runtime.nowPlaying?.showId).toBe("a")

    await orch.notThisOne("drop-show", "tt1:1:1")
    expect(memStore.shows[0]!.enabled).toBe(false)
    expect(memStore.runtime.running).toBe(false)
    expect(memStore.runtime.notice).toMatch(/Turned off Show A\. None of the other shows has episodes/)
    expect(memStore.runtime.resume).toBeUndefined()
  })

  it("never on a film turns the film off", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0)
    memStore.shows = [{ ...memStore.shows[0]!, id: "m", imdbId: "tt9", name: "Film", kind: "movie" }]
    addShow("a", "tt1")
    await startAndPlay()
    await orch.notThisOne("never")
    await waitForPending(2)
    expect(memStore.shows[0]!.enabled).toBe(false)
    expect(pending[1]!.key.startsWith("tt1:")).toBe(true)
  })
})

describe("Up next", () => {
  const nearEnd = { paused: false, position: 24 * 60 - 65, duration: 24 * 60, volume: 100 }

  it("shows the next episode in mpv about a minute before the end", async () => {
    await startAndPlay()
    playbackState = { ...nearEnd, position: 600 }
    await vi.advanceTimersByTimeAsync(18 * 60_000)
    expect(osd).toEqual([])
    playbackState = nearEnd
    await vi.advanceTimersByTimeAsync(2 * 60_000)
    await flush()
    expect(osd).toEqual(["Up next: Show A · S1E2"])

    await orch.playerEnded(launchIds[0])
    await waitForPending(2)
    expect(pending[1]!.key).toBe("tt1:1:2")
  })

  it("plays the very episode it announced, though the shuffle would now pick another", async () => {
    const random = vi.spyOn(Math, "random").mockReturnValue(0)
    memStore.policy.mode = "random-episode"
    episodeCounts.tt1 = 4
    await startAndPlay()
    expect(pending[0]!.key).toBe("tt1:1:1")
    playbackState = nearEnd
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    await flush()
    expect(osd).toEqual(["Up next: Show A · S1E2"])

    random.mockReturnValue(0.99)
    await orch.playerEnded(launchIds[0])
    await waitForPending(2)
    expect(pending[1]!.key).toBe("tt1:1:2")
  })

  it("names the prepared show when the binge is over", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0)
    memStore.policy.bingeCount = 1
    addShow("b", "tt2")
    await startAndPlay()
    playbackState = nearEnd
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    await flush()
    expect(osd).toEqual(["Up next: Show B · S1E1"])
  })

  it("waits while mpv is paused near the end", async () => {
    await startAndPlay()
    playbackState = { ...nearEnd, paused: true }
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    await flush()
    expect(osd).toEqual([])

    playbackState = nearEnd
    await vi.advanceTimersByTimeAsync(6_000)
    await flush()
    expect(osd).toHaveLength(1)
  })

  it("goes by mpv's own length when the runtime is off", async () => {
    await startAndPlay()
    // The file is 30 minutes, not the 24 Cinemeta said.
    playbackState = { paused: false, position: 19 * 60, duration: 30 * 60, volume: 100 }
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    await flush()
    expect(osd).toEqual([])

    playbackState = { ...playbackState, position: 30 * 60 - 62 }
    await vi.advanceTimersByTimeAsync(2 * 60_000)
    await flush()
    expect(osd).toHaveLength(1)
  })

  it("stays quiet when turned off in Behavior", async () => {
    memStore.policy.upNext = false
    await startAndPlay()
    playbackState = nearEnd
    await vi.advanceTimersByTimeAsync(23 * 60_000)
    await flush()
    expect(osd).toEqual([])
  })

  it("stays quiet when turned off while the episode plays", async () => {
    await startAndPlay()
    memStore.policy.upNext = false
    playbackState = nearEnd
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    await flush()
    expect(osd).toEqual([])
  })

  it("stays quiet when the sleep timer stops after this episode", async () => {
    await startAndPlay()
    await orch.setSleepTimer("episode")
    playbackState = nearEnd
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    await flush()
    expect(osd).toEqual([])
  })

  it("uses the announced pick once, for whatever moves on first", async () => {
    await startAndPlay()
    playbackState = nearEnd
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    await flush()
    expect(osd).toEqual(["Up next: Show A · S1E2"])

    // Next before the end plays what was announced; the one after is picked afresh.
    await orch.advance("next")
    await waitForPending(2)
    expect(pending[1]!.key).toBe("tt1:1:2")
    pending[1]!.release(true)
    await flush()
    await orch.advance("next")
    await waitForPending(3)
    expect(pending[2]!.key).toBe("tt1:1:3")
  })
})

describe("Up next, harder cases", () => {
  const nearEnd = { paused: false, position: 24 * 60 - 65, duration: 24 * 60, volume: 100 }

  it("follows a lowered binge count instead of the one at the announcement", async () => {
    memStore.policy.bingeCount = 3
    await startAndPlay()
    expect(memStore.runtime.bingeRemaining).toBe(2)
    playbackState = nearEnd
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    await flush()
    expect(osd).toEqual(["Up next: Show A · S1E2"])

    // Behavior now says 2 in a row (the policy route lowers the binge under way).
    memStore.policy.bingeCount = 2
    memStore.runtime.bingeRemaining = 1
    await orch.playerEnded(launchIds[0])
    await waitForPending(2)
    expect(pending[1]!.key).toBe("tt1:1:2")
    expect(memStore.runtime.bingeRemaining).toBe(0)
  })

  it("hops instead when the binge was cut to one after the announcement", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0)
    memStore.policy.bingeCount = 3
    addShow("b", "tt2")
    await startAndPlay()
    playbackState = nearEnd
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    await flush()
    expect(osd).toEqual(["Up next: Show A · S1E2"])

    memStore.shows[0]!.bingeCount = 1
    memStore.runtime.bingeRemaining = 0
    await orch.playerEnded(launchIds[0])
    await waitForPending(2)
    expect(pending[1]!.key.startsWith("tt2:")).toBe(true)
  })

  it("is set up again when a manual Next fails and the episode keeps playing", async () => {
    await startAndPlay()
    playbackState = { ...nearEnd, position: 300 }
    metaFail = true
    orch.clearEpisodeCache()
    await orch.advance("next")
    expect(memStore.runtime.lastError).toMatch(/Cinemeta/)
    expect(pending).toHaveLength(1)

    metaFail = false
    playbackState = nearEnd
    await vi.advanceTimersByTimeAsync(12 * 60_000)
    await flush()
    expect(osd).toEqual(["Up next: Show A · S1E2"])
  })

  it("still shows it after a seek back from the last seconds", async () => {
    await startAndPlay()
    playbackState = { ...nearEnd, position: 24 * 60 - 5 }
    await vi.advanceTimersByTimeAsync(11 * 60_000)
    await flush()
    expect(osd).toEqual([])

    playbackState = nearEnd
    await vi.advanceTimersByTimeAsync(20_000)
    await flush()
    expect(osd).toEqual(["Up next: Show A · S1E2"])
  })

  it("looks early enough for a file much shorter than Cinemeta's runtime", async () => {
    await startAndPlay()
    // A 12-minute file for an episode Cinemeta says is 24 minutes.
    playbackState = { paused: false, position: 12 * 60 - 65, duration: 12 * 60, volume: 100 }
    await vi.advanceTimersByTimeAsync(10 * 60_000 + 30_000)
    await flush()
    expect(osd).toEqual(["Up next: Show A · S1E2"])
  })
})

describe("Discord presence", () => {
  it("shows the episode once mpv has opened it, with its real start and runtime", async () => {
    memStore.policy.discordPresence = true
    await orch.startTv()
    await waitForPending(1)
    // Nothing yet while the stream resolves.
    expect(presenceCalls.filter(Boolean)).toEqual([])
    pending[0]!.release(true)
    await flush()
    const shown = presenceCalls.filter(Boolean) as {
      show: string
      season: number
      episode: number
      title: string
      startedAt: number
      endsAt: number
    }[]
    expect(shown).toHaveLength(1)
    const np = memStore.runtime.nowPlaying!
    expect(shown[0]).toMatchObject({ show: "Show A", season: np.season, episode: np.episode, title: np.episodeName })
    expect(Math.abs(shown[0]!.startedAt - Date.now())).toBeLessThan(2000)
    // The runtime (24 min), not advanceAt, which would include buffer minutes.
    expect(shown[0]!.endsAt - shown[0]!.startedAt).toBe(24 * 60_000)
  })

  it("counts a resumed episode from where it would have started", async () => {
    memStore.policy.discordPresence = true
    memStore.runtime.resume = {
      showId: "a",
      episodeId: "tt1:1:2",
      season: 1,
      episode: 2,
      episodeName: "Ep 2",
      label: "S1E2",
      positionSec: 600,
      savedAt: new Date().toISOString(),
    }
    await orch.startTv()
    await waitForPending(1)
    pending[0]!.release(true)
    await flush()
    const shown = presenceCalls.filter(Boolean) as { startedAt: number; endsAt: number }[]
    expect(shown).toHaveLength(1)
    expect(Math.abs(shown[0]!.startedAt - (Date.now() - 600_000))).toBeLessThan(2000)
    expect(shown[0]!.endsAt - shown[0]!.startedAt).toBe(24 * 60_000)
  })

  it("stays off unless turned on", async () => {
    await orch.startTv()
    await waitForPending(1)
    pending[0]!.release(true)
    await flush()
    expect(presenceCalls.filter(Boolean)).toEqual([])
  })

  it("clears it when TV mode stops", async () => {
    memStore.policy.discordPresence = true
    await orch.startTv()
    await waitForPending(1)
    pending[0]!.release(true)
    await flush()
    presenceCalls.length = 0
    await orch.stopTv()
    expect(presenceCalls).toEqual([null])
  })

  it("clears it when playback fails", async () => {
    memStore.policy.discordPresence = true
    await orch.startTv()
    await waitForPending(1)
    pending[0]!.release(false)
    await flush()
    expect(presenceCalls).toContain(null)
    expect(presenceCalls.filter(Boolean)).toEqual([])
  })

  it("clears it when mpv can't open the stream", async () => {
    memStore.policy.discordPresence = true
    await orch.startTv()
    await waitForPending(1)
    pending[0]!.release(true)
    await flush()
    presenceCalls.length = 0
    await orch.playerFailed(memStore.runtime.nowPlaying!.launchId, 2)
    expect(presenceCalls[0]).toBeNull()
  })

  it("puts it up for what is on when turned on mid-episode", async () => {
    await orch.startTv()
    await waitForPending(1)
    pending[0]!.release(true)
    await flush()
    expect(presenceCalls.filter(Boolean)).toEqual([])
    orch.refreshPresence({ ...memStore, policy: { ...memStore.policy, discordPresence: true } })
    const shown = presenceCalls.filter(Boolean) as { show: string; startedAt: number; endsAt: number }[]
    expect(shown).toHaveLength(1)
    expect(shown[0]!.show).toBe("Show A")
    expect(shown[0]!.endsAt - shown[0]!.startedAt).toBe(24 * 60_000)
  })
})

describe("skipping openings and endings", () => {
  it("asks the player for skip times as Behavior says, and keeps what it found", async () => {
    memStore.policy.skipIntros = "auto"
    launchSkips = [{ kind: "op", start: 80, end: 170 }]
    await orch.startTv()
    await waitForPending(1)
    expect(playOpts[0]).toMatchObject({ skipIntros: "auto" })
    pending[0]!.release(true)
    await flush()
    expect(memStore.runtime.nowPlaying?.skips).toEqual([{ kind: "op", start: 80, end: 170 }])
  })

  it("defaults to a skip prompt for stores from before the setting", async () => {
    delete memStore.policy.skipIntros
    await orch.startTv()
    await waitForPending(1)
    expect(playOpts[0]).toMatchObject({ skipIntros: "button" })
    pending[0]!.release(true)
    await flush()
    expect(memStore.runtime.nowPlaying?.skips).toBeUndefined()
  })

  it("passes the episode's number across seasons for long runners", async () => {
    seasonCounts.tt1 = 3
    episodeCounts.tt1 = 4
    memStore.policy.mode = "continue-then-hop"
    memStore.runtime.resume = {
      showId: "a",
      episodeId: "tt1:3:2",
      season: 3,
      episode: 2,
      episodeName: "Ep 2",
      label: "S3E2",
      positionSec: 0,
      savedAt: new Date().toISOString(),
    }
    await orch.startTv()
    await waitForPending(1)
    expect(playOpts[0]).toMatchObject({ skipHints: { absoluteEpisode: 10 } })
  })
})


describe("Channels", () => {
  const nearEnd = { paused: false, position: 24 * 60 - 65, duration: 24 * 60, volume: 100 }

  function addChannel(id: string, showIds: string[], extra: Partial<NonNullable<AppStore["channels"]>[number]> = {}) {
    memStore.channels = [...(memStore.channels ?? []), { id, name: `Channel ${id}`, showIds, ...extra }]
  }

  beforeEach(() => {
    addShow("b", "tt2")
    addShow("c", "tt3")
  })

  it("picks only from the shows in the active channel", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0)
    memStore.policy.bingeCount = 1
    addChannel("ch-x", ["tt2", "tt3"])
    memStore.runtime.activeChannelId = "ch-x"
    await startAndPlay()
    expect(pending[0]!.key.startsWith("tt2:")).toBe(true)
    for (let i = 1; i <= 4; i++) {
      await orch.advance("ended")
      await waitForPending(i + 1)
      expect(pending[i]!.key.startsWith("tt1:")).toBe(false)
      pending[i]!.release(true)
      await flush()
    }
  })

  it("Everything (no channel, or a deleted one) picks from the whole shelf", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0)
    memStore.runtime.activeChannelId = "ch-deleted"
    await startAndPlay()
    expect(pending[0]!.key.startsWith("tt1:")).toBe(true)
  })

  it("applies the channel's overrides, under a show's own settings", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0)
    memStore.policy.bingeCount = 3
    memStore.progress.b = "tt2:1:1"
    addChannel("ch-x", ["tt2", "tt3"], { bingeCount: 2, order: "inOrder" })
    memStore.runtime.activeChannelId = "ch-x"
    memStore.policy.mode = "random-episode"
    await startAndPlay()
    // In order, from the channel: the episode after the saved one.
    expect(pending[0]!.key).toBe("tt2:1:2")
    expect(memStore.runtime.bingeRemaining).toBe(1)
    await orch.stopTv({ forgetSpot: true })

    memStore.shows.find((s) => s.id === "b")!.bingeCount = 1
    await startAndPlay()
    expect(memStore.runtime.bingeRemaining).toBe(0)
  })

  it("can't switch to a channel with no show turned on, and says why", async () => {
    memStore.shows.find((s) => s.id === "c")!.enabled = false
    addChannel("ch-empty", ["tt3"])
    await expect(orch.switchChannel("ch-empty")).rejects.toThrow(/None of the shows in “Channel ch-empty” is turned on/)
    await expect(orch.switchChannel("ch-missing")).rejects.toBeInstanceOf(orch.ChannelError)
    expect(memStore.runtime.activeChannelId).toBeUndefined()
  })

  it("won't start a channel whose shows were all turned off since", async () => {
    addChannel("ch-x", ["tt3"])
    memStore.runtime.activeChannelId = "ch-x"
    memStore.shows.find((s) => s.id === "c")!.enabled = false
    const after = await orch.startTv()
    expect(after.runtime.running).toBe(false)
    expect(after.runtime.lastError).toMatch(/“Channel ch-x”/)
    expect(pending).toEqual([])
  })

  it("switching mid-episode keeps the episode on and takes the next pick from the new channel", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0)
    memStore.policy.bingeCount = 3
    addChannel("ch-x", ["tt3"])
    await startAndPlay()
    expect(pending[0]!.key).toBe("tt1:1:1")
    const playing = memStore.runtime.nowPlaying

    await orch.switchChannel("ch-x")
    await flush()
    expect(pending).toHaveLength(1)
    expect(memStore.runtime.nowPlaying).toEqual(playing)
    expect(memStore.runtime.activeChannelId).toBe("ch-x")
    expect(memStore.runtime.notice).toMatch(/Channel ch-x/)

    // The binge of Show A ends with the switch: the next episode is the channel's.
    await orch.playerEnded(launchIds[0])
    await waitForPending(2)
    expect(pending[1]!.key.startsWith("tt3:")).toBe(true)
  })

  it("a fallback timer of the episode on still moves on after a switch", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0)
    addChannel("ch-x", ["tt3"])
    await startAndPlay()
    await orch.switchChannel("ch-x")
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    await waitForPending(2)
    expect(pending[1]!.key.startsWith("tt3:")).toBe(true)
  })

  it("drops the show prepared for the old channel", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0)
    memStore.policy.bingeCount = 1
    addChannel("ch-x", ["tt3"])
    await startAndPlay()
    // The next-show prefetch (8 s in) prepares Show B from Everything.
    await vi.advanceTimersByTimeAsync(10_000)
    for (let i = 0; i < 5; i++) await flush()

    await orch.switchChannel("ch-x")
    await orch.advance("ended")
    await waitForPending(2)
    expect(pending[1]!.key.startsWith("tt3:")).toBe(true)
  })

  it("replaces an Up next from the old channel and plays the new channel's pick", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0)
    memStore.policy.bingeCount = 1
    addChannel("ch-x", ["tt3"])
    await startAndPlay()
    playbackState = nearEnd
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    await flush()
    expect(osd).toEqual(["Up next: Show B · S1E1"])

    await orch.switchChannel("ch-x")
    for (let i = 0; i < 5; i++) await flush()
    expect(osd.at(-1)).toBe("Up next: Show C · S1E1")

    await orch.playerEnded(launchIds[0])
    await waitForPending(2)
    expect(pending[1]!.key).toBe("tt3:1:1")
  })

  it("switch now starts the new channel at once, and the old player's report is ignored", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0)
    addChannel("ch-x", ["tt3"])
    await startAndPlay()
    await orch.switchChannel("ch-x", { now: true })
    await waitForPending(2)
    expect(pending[1]!.key.startsWith("tt3:")).toBe(true)
    expect(memStore.runtime.nowPlaying?.showId).toBe("c")

    await orch.playerEnded(launchIds[0])
    await flush()
    expect(pending).toHaveLength(2)
  })

  it("switch now while TV mode is off starts it on that channel", async () => {
    addChannel("ch-x", ["tt3"])
    await orch.switchChannel("ch-x", { now: true })
    await waitForPending(1)
    expect(pending[0]!.key.startsWith("tt3:")).toBe(true)
    expect(memStore.runtime.running).toBe(true)
  })

  it("after the active channel is deleted, the next pick comes from Everything", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0)
    memStore.policy.bingeCount = 1
    addChannel("ch-x", ["tt3"])
    memStore.runtime.activeChannelId = "ch-x"
    await startAndPlay()
    expect(pending[0]!.key.startsWith("tt3:")).toBe(true)
    await vi.advanceTimersByTimeAsync(10_000)
    for (let i = 0; i < 5; i++) await flush()

    // What DELETE /api/channels/<id> does.
    memStore.channels = []
    memStore.runtime.activeChannelId = null
    orch.replanPicks()
    await orch.advance("ended")
    await waitForPending(2)
    expect(pending[1]!.key.startsWith("tt1:")).toBe(true)
  })

  it("starts afresh in the channel instead of resuming a show from outside it", async () => {
    addChannel("ch-x", ["tt3"])
    memStore.runtime.activeChannelId = "ch-x"
    memStore.runtime.resume = {
      showId: "a",
      episodeId: "tt1:1:2",
      season: 1,
      episode: 2,
      episodeName: "Ep 2",
      label: "S1E2",
      positionSec: 300,
      savedAt: new Date().toISOString(),
    }
    await orch.startTv()
    await waitForPending(1)
    expect(pending[0]!.key.startsWith("tt3:")).toBe(true)
    expect(startOffsets[0]).toBe(0)
  })

  it("turning off the channel's last show stops TV mode and names the channel", async () => {
    addChannel("ch-x", ["tt3"])
    memStore.runtime.activeChannelId = "ch-x"
    await startAndPlay()
    const after = await orch.notThisOne("drop-show")
    expect(after.runtime.running).toBe(false)
    expect(after.runtime.notice).toMatch(/No other show in “Channel ch-x” is on/)
  })
})

describe("Skipping filler and recaps", () => {
  beforeEach(() => {
    skippableKeys = new Set()
    skippableCalls.length = 0
  })

  it("doesn't look anything up while both settings are off", async () => {
    skippableKeys = new Set(["1:1", "1:2"])
    memStore.progress.a = "tt1:1:0"
    memStore.policy.mode = "continue-then-hop"
    await orch.startTv()
    await waitForPending(1)
    expect(skippableCalls).toHaveLength(0)
    expect(pending[0]!.key).toBe("tt1:1:1")
  })

  it("leaves out episodes marked filler", async () => {
    memStore.policy.skipFiller = true
    memStore.policy.mode = "continue-then-hop"
    skippableKeys = new Set(["1:1", "1:2"])
    await orch.startTv()
    await waitForPending(1)
    expect(pending[0]!.key).toBe("tt1:1:3")
    expect(skippableCalls[0]).toMatchObject({ imdbId: "tt1", opts: { filler: true, recap: false } })
  })

  it("keeps the whole list when every episode would be skipped", async () => {
    memStore.policy.skipRecaps = true
    memStore.policy.mode = "continue-then-hop"
    skippableKeys = new Set(["1:1", "1:2", "1:3"])
    await orch.startTv()
    await waitForPending(1)
    expect(pending[0]!.key.startsWith("tt1:1:")).toBe(true)
  })
})

describe("The streaming server dying mid-episode", () => {
  const midway = { paused: false, position: 600, duration: 1440, volume: 100 }

  it("starts the same episode again where it was", async () => {
    await startAndPlay()
    playbackState = midway
    await vi.advanceTimersByTimeAsync(25_000)
    serverUp = false
    await orch.playerEnded(launchIds[0])
    await waitForPending(2)
    expect(pending[1]!.key).toBe(pending[0]!.key)
    expect(startOffsets[1]).toBe(590)
    expect(memStore.runtime.notice).toMatch(/streaming server stopped/)
  })

  it("moves on as usual when the server is fine", async () => {
    await startAndPlay()
    playbackState = midway
    await vi.advanceTimersByTimeAsync(25_000)
    await orch.playerEnded(launchIds[0])
    await waitForPending(2)
    expect(pending[1]!.key).not.toBe(pending[0]!.key)
  })

  it("moves on when the episode was nearly over", async () => {
    await startAndPlay()
    playbackState = { ...midway, position: 1400 }
    await vi.advanceTimersByTimeAsync(25_000)
    serverUp = false
    await orch.playerEnded(launchIds[0])
    await waitForPending(2)
    expect(pending[1]!.key).not.toBe(pending[0]!.key)
  })

  it("gives up on the episode after two tries", async () => {
    await startAndPlay()
    serverUp = false
    for (let i = 0; i < 2; i++) {
      playbackState = midway
      await vi.advanceTimersByTimeAsync(25_000)
      await orch.playerEnded(memStore.runtime.nowPlaying!.launchId)
      await waitForPending(i + 2)
      pending[i + 1]!.release()
      await flush()
    }
    expect(pending[2]!.key).toBe(pending[0]!.key)
    playbackState = midway
    await vi.advanceTimersByTimeAsync(25_000)
    await orch.playerEnded(memStore.runtime.nowPlaying!.launchId)
    await waitForPending(4)
    expect(pending[3]!.key).not.toBe(pending[0]!.key)
  })
})

describe("A stream that never starts", () => {
  const loading = { paused: false, position: null, duration: null, volume: 100 }

  it("tries another stream for the episode and keeps that torrent out of later picks", async () => {
    const { pinPlaying, isDead, forgetEngines } = await import("@/lib/stream-engines")
    const hash = "a".repeat(40)
    await startAndPlay()
    pinPlaying("http://127.0.0.1:11470", `http://127.0.0.1:11470/${hash}/4`)
    playbackState = loading
    await vi.advanceTimersByTimeAsync(100_000)
    await waitForPending(2)
    expect(pending[1]!.key).toBe(pending[0]!.key)
    expect(isDead(hash)).toBe(true)
    forgetEngines()
  })

  it("moves on to another episode when it isn't a torrent", async () => {
    await startAndPlay()
    playbackState = loading
    await vi.advanceTimersByTimeAsync(100_000)
    await waitForPending(2)
    expect(pending[1]!.key).not.toBe(pending[0]!.key)
  })

  it("leaves a stream alone once it shows a position", async () => {
    await startAndPlay()
    playbackState = { paused: false, position: 3, duration: 1440, volume: 100 }
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(pending).toHaveLength(1)
  })
})

describe("A stream that stops sending data mid-episode", () => {
  const frozen = { paused: false, position: 1186.811, duration: 1466.474, volume: 100 }
  const hash = "d".repeat(40)
  const starved = { pausedForCache: true, path: `http://127.0.0.1:11470/${hash}/40` }

  afterEach(async () => {
    const { forgetEngines } = await import("@/lib/stream-engines")
    forgetEngines()
  })

  it("picks the episode up where it froze on another stream, and keeps the pack out", async () => {
    const { isDead } = await import("@/lib/stream-engines")
    await startAndPlay()
    playbackState = frozen
    streamHealth = starved
    await vi.advanceTimersByTimeAsync(3 * 60_000)
    await waitForPending(2)
    expect(pending[1]!.key).toBe(pending[0]!.key)
    expect(startOffsets[1]).toBe(1176)
    // Found from mpv's own path: this server had lost track of the torrent.
    expect(isDead(hash)).toBe(true)
    expect(memStore.runtime.notice).toMatch(/stopped sending data/)
  })

  it("moves on to another episode after two tries", async () => {
    await startAndPlay()
    for (let i = 0; i < 2; i++) {
      playbackState = frozen
      streamHealth = starved
      await vi.advanceTimersByTimeAsync(3 * 60_000)
      await waitForPending(i + 2)
      pending[i + 1]!.release()
      await flush()
    }
    playbackState = frozen
    streamHealth = starved
    await vi.advanceTimersByTimeAsync(3 * 60_000)
    await waitForPending(4)
    expect(pending[3]!.key).not.toBe(pending[0]!.key)
  })

  it("waits out a short buffer", async () => {
    await startAndPlay()
    playbackState = frozen
    streamHealth = starved
    await vi.advanceTimersByTimeAsync(80_000)
    playbackState = { ...frozen, position: 1200 }
    streamHealth = { ...starved, pausedForCache: false }
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(pending).toHaveLength(1)
  })

  it("leaves it alone when the viewer paused", async () => {
    await startAndPlay()
    playbackState = { ...frozen, paused: true }
    streamHealth = starved
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(pending).toHaveLength(1)
  })
})

describe("A streaming server that keeps timing out", () => {
  it("waits and tries the same episode again instead of skipping the shelf", async () => {
    await orch.startTv()
    await waitForPending(1)
    launchBusy = true
    pending[0]!.release(false)
    await flush()
    expect(memStore.runtime.running).toBe(true)
    expect(memStore.runtime.notice).toMatch(/try this episode again in 1 min/)
    expect(pending).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(61_000)
    await waitForPending(2)
    expect(pending[1]!.key).toBe(pending[0]!.key)
    launchBusy = false
    pending[1]!.release(true)
    await flush()
    expect(launched).toEqual([pending[0]!.key])
  })

  it("stops TV mode only after waiting about 20 minutes", async () => {
    await orch.startTv()
    launchBusy = true
    for (let i = 0; i < 5; i++) {
      await waitForPending(i + 1)
      pending[i]!.release(false)
      await flush()
      await vi.advanceTimersByTimeAsync(10 * 60_000 + 1_000)
    }
    expect(new Set(pending.map((p) => p.key)).size).toBe(1)
    expect(memStore.runtime.running).toBe(false)
    expect(memStore.runtime.lastError).toMatch(/after waiting 19 min/)
  })
})

describe("Skips in a row", () => {
  it("start counting again once an episode plays for a minute", async () => {
    await orch.startTv()
    for (let i = 0; i < 6; i++) {
      await waitForPending(i + 1)
      pending[i]!.release(false)
      await flush()
    }
    await waitForPending(7)
    pending[6]!.release(true)
    await flush()
    playbackState = { paused: false, position: 5, duration: 1440, volume: 100 }
    await vi.advanceTimersByTimeAsync(21_000)
    playbackState = { ...playbackState, position: 80 }
    await vi.advanceTimersByTimeAsync(21_000)
    await orch.playerFailed(launchIds[6])
    for (let i = 7; i < 13; i++) {
      await waitForPending(i + 1)
      pending[i]!.release(false)
      await flush()
    }
    // Six more failures after a good run don't add up to the nine-skip limit.
    expect(memStore.runtime.running).toBe(true)
  })
})
