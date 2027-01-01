import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { DEFAULT_POLICY, DEFAULT_STORE, type AppStore } from "@/lib/types"
import {
  browserPhase,
  browserPlaybackState,
  noteBrowserHeartbeat,
  onPlaybackStatus,
  playbackHolder,
  playbackStatusPayload,
  probeLaunch,
  recordBrowserLaunch,
  resetBrowserPlayback,
  setPlaybackHolder,
  takeoverPending,
  PREPARING_TIMEOUT_MS,
  QUIET_AFTER_MS,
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

const PLAY = "http://127.0.0.1:11470/" + "c".repeat(40) + "/0"
const CAPS = {
  formats: ["mp4"],
  videoCodecs: ["h264"],
  audioCodecs: ["aac"],
  maxAudioChannels: 2,
}

function stubDirectProbe() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const href = String(url)
      if (href.includes("/hlsv2/probe")) {
        return Response.json({
          format: { name: "mp4", duration: "1400" },
          streams: [
            { track: "video", codec: "h264" },
            { track: "audio", codec: "aac", channels: 2 },
          ],
        })
      }
      if (init?.method === "HEAD" || href === PLAY) {
        return new Response(null, { status: 200, headers: { "Accept-Ranges": "bytes" } })
      }
      return new Response("no", { status: 404 })
    }),
  )
}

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
  recordBrowserLaunch({ launchId: "launch-mpv", playUrl: PLAY })
})

afterEach(async () => {
  resetBrowserPlayback()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe("takeover and handback", () => {
  it("leaves mpv playing until the browser reports first playable data", async () => {
    stubDirectProbe()
    await orch.setPlaybackTarget("browser", "iphone")
    expect(takeoverPending()).toBe(true)
    expect(playbackHolder()).toEqual({ target: "mpv" })
    expect(stopCalls.length).toBe(0)
    expect(browserPhase().phase).toBe("preparing")
    expect(playbackStatusPayload().startAtSec).toBe(400)

    const probed = await probeLaunch("launch-mpv", CAPS)
    expect(probed.mode).toBe("direct")
    expect(browserPhase()).toMatchObject({ phase: "preparing", mode: "direct" })
    expect(playbackHolder().target).toBe("mpv")

    noteBrowserHeartbeat({
      launchId: "launch-mpv",
      position: 401,
      duration: 1400,
      paused: false,
      buffering: false,
    })
    await vi.waitFor(() => expect(stopCalls.length).toBeGreaterThan(0))
    expect(playbackHolder()).toEqual({ target: "browser", device: "iphone" })
    expect(browserPhase().phase).toBe("ready")
    expect(startOffsets.length).toBe(0)
  })

  it("cancel leaves ownership with mpv", async () => {
    await orch.setPlaybackTarget("browser", "iphone")
    await orch.setPlaybackTarget("mpv")
    expect(takeoverPending()).toBe(false)
    expect(playbackHolder()).toEqual({ target: "mpv" })
    expect(stopCalls.length).toBe(0)
  })

  it("preparing times out without changing ownership", async () => {
    await orch.setPlaybackTarget("browser", "iphone")
    await vi.advanceTimersByTimeAsync(PREPARING_TIMEOUT_MS)
    expect(playbackHolder()).toEqual({ target: "mpv" })
    expect(browserPhase()).toMatchObject({ phase: "failed", error: { code: "prepare_timeout" } })
    expect(stopCalls.length).toBe(0)
  })

  it("hands back to mpv at the browser's last reported position", async () => {
    setPlaybackHolder("browser", "iphone")
    recordBrowserLaunch({
      launchId: "launch-mpv",
      playUrl: PLAY,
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

  it("quiet heartbeat saves position, marks idle, and does not start mpv", async () => {
    setPlaybackHolder("browser", "iphone")
    recordBrowserLaunch({ launchId: "launch-mpv", playUrl: PLAY })
    noteBrowserHeartbeat({
      launchId: "launch-mpv",
      position: 512,
      duration: 1400,
      paused: false,
      buffering: false,
    })
    await vi.advanceTimersByTimeAsync(QUIET_AFTER_MS)
    await vi.waitFor(() => expect(memStore.runtime.resume?.positionSec).toBe(507))
    expect(browserPlaybackState()?.paused).toBe(true)
    expect(browserPhase().idle).toBe(true)
    expect(playbackHolder().target).toBe("browser")
    expect(startOffsets.length).toBe(0)
  })

  it("pushes status when a takeover starts", async () => {
    const seen: string[] = []
    const off = onPlaybackStatus((payload) => {
      seen.push(`${payload.target}:${payload.browser?.phase ?? ""}`)
    })
    await orch.setPlaybackTarget("browser", "mac")
    off()
    expect(seen.some((row) => row.startsWith("mpv:preparing"))).toBe(true)
    expect(playbackStatusPayload().browser?.phase).toBe("preparing")
  })
})
