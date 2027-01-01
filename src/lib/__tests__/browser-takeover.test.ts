import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { DEFAULT_POLICY, DEFAULT_STORE, type AppStore } from "@/lib/types"
import {
  noteBrowserHeartbeat,
  playbackHolder,
  recordBrowserLaunch,
  resetBrowserPlayback,
  setPlaybackHolder,
} from "@/lib/browser-playback"

let memStore: AppStore
vi.mock("@/lib/store", () => ({
  readStore: async () => structuredClone(memStore),
  updateStore: async (mutator: (s: AppStore) => AppStore | void) => {
    const current = structuredClone(memStore)
    memStore = structuredClone(mutator(current) ?? current)
    return structuredClone(memStore)
  },
}))
vi.mock("@/lib/log", () => ({ logEvent: () => undefined }))

let mpvPosition = 400
const stopCalls: number[] = []
vi.mock("@/lib/mpv-ipc", () => ({
  getPlaybackState: async () => ({ paused: false, position: mpvPosition, duration: 1400, volume: 100 }),
  getStreamHealth: async () => null,
  showText: async () => undefined,
}))
vi.mock("child_process", () => ({
  execFile: (_cmd: string, _args: string[], cb: (err: Error | null, out: string) => void) => cb(null, ""),
}))
vi.mock("@/lib/stremio", () => ({
  buildEpisodeDeepLink: (id: string, s: number, e: number) => `stremio:///${id}/${s}/${e}`,
  setStayAwake: async () => undefined,
}))
vi.mock("@/lib/cinemeta", () => ({
  getSeriesMeta: async (imdbId: string) => ({ id: imdbId, name: imdbId }),
  episodesFromMeta: () => [{ id: "tt1:1:1", season: 1, episode: 1, name: "Ep 1" }],
}))
vi.mock("@/lib/jikan", () => ({
  episodeKey: (season: number, episode: number) => `${season}:${episode}`,
  skippableEpisodes: async () => new Set(),
}))
vi.mock("@/lib/discord", () => ({ setPresence: () => undefined, stopPresence: () => undefined }))
vi.mock("@/lib/streams", async (original) => {
  const real = await original<typeof import("@/lib/streams")>()
  return { ...real, limitToLocalEpisodes: async (_s: unknown, eps: unknown) => eps }
})

const startOffsets: number[] = []
vi.mock("@/lib/player", () => ({
  streamServerUp: async () => true,
  streamKey: (id: string, s: number, e: number) => `${id}:${s}:${e}`,
  prepareTopStream: async () => null,
  isPlayerRunning: async () => true,
  stopPlayer: async () => {
    stopCalls.push(1)
  },
  playTopStream: async (
    _id: string,
    _s: number,
    _e: number,
    opts?: { startAtSec?: number; launchId?: string },
  ) => {
    startOffsets.push(opts?.startAtSec ?? 0)
    if (opts?.launchId) {
      recordBrowserLaunch({
        launchId: opts.launchId,
        playUrl: "http://127.0.0.1:11470/" + "c".repeat(40) + "/0",
        startAtSec: opts.startAtSec,
      })
    }
    return { ok: true, mock: false, detail: "Playing" }
  },
}))

const orch = await import("@/lib/orchestrator")

beforeEach(() => {
  vi.useFakeTimers()
  resetBrowserPlayback()
  stopCalls.length = 0
  startOffsets.length = 0
  mpvPosition = 400
  memStore = structuredClone({
    ...DEFAULT_STORE,
    policy: { ...DEFAULT_POLICY, stayAwake: false, mockLaunch: false },
    shows: [
      {
        id: "a",
        imdbId: "tt1",
        name: "Show A",
        runtimeMinutes: 24,
        enabled: true,
        weight: 1,
        episodeCount: 1,
        addedAt: "2026-01-01T00:00:00Z",
      },
    ],
    runtime: {
      ...DEFAULT_STORE.runtime,
      running: true,
      nowPlaying: {
        showId: "a",
        showName: "Show A",
        imdbId: "tt1",
        episodeId: "tt1:1:1",
        season: 1,
        episode: 1,
        episodeName: "Ep 1",
        label: "S1E1",
        deepLink: "",
        startedAt: new Date().toISOString(),
        advanceAt: new Date(Date.now() + 60_000).toISOString(),
        launchId: "launch-mpv",
        playerStarted: true,
      },
    },
  })
})

afterEach(async () => {
  resetBrowserPlayback()
  vi.useRealTimers()
})

describe("takeover and handback", () => {
  it("stops mpv and continues the same episode in the browser", async () => {
    await orch.setPlaybackTarget("browser", "iphone")
    await vi.waitFor(() => expect(startOffsets.length).toBeGreaterThan(0))
    expect(stopCalls.length).toBeGreaterThan(0)
    expect(playbackHolder()).toEqual({ target: "browser", device: "iphone" })
    expect(startOffsets.at(-1)).toBe(400)
    expect(memStore.runtime.nowPlaying?.episodeId).toBe("tt1:1:1")
  })

  it("hands back to mpv at the browser's last reported position", async () => {
    setPlaybackHolder("browser", "iphone")
    recordBrowserLaunch({
      launchId: "launch-mpv",
      playUrl: "http://127.0.0.1:11470/" + "c".repeat(40) + "/0",
    })
    noteBrowserHeartbeat({
      launchId: "launch-mpv",
      position: 512,
      duration: 1400,
      paused: false,
      buffering: false,
    })
    await orch.setPlaybackTarget("mpv")
    await vi.waitFor(() => expect(startOffsets.length).toBeGreaterThan(0))
    expect(playbackHolder()).toEqual({ target: "mpv" })
    expect(startOffsets.at(-1)).toBe(512)
  })
})
