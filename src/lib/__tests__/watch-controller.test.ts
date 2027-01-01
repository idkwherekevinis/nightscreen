/** @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createWatchController } from "@/lib/watch/controller"
import { DEFAULT_POLICY } from "@/lib/types"

const apiFetch = vi.fn()
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  apiFetch: (...args: unknown[]) => apiFetch(...args),
}))

const assReady = vi.fn<() => Promise<void>>()
vi.mock("jassub", () => ({
  default: class {
    canvas = document.createElement("canvas")
    ready: Promise<void>
    constructor({ video, subContent }: { video: HTMLVideoElement; subContent: string }) {
      this.canvas.dataset.subs = subContent
      video.after(this.canvas)
      this.ready = assReady()
    }
    resize = async () => undefined
    destroy = async () => this.canvas.remove()
  },
}))

type Call = { url: string; body: Record<string, unknown> | undefined }
let calls: Call[]
let probe: () => Response
let playback: Record<string, unknown>

const pendingStatus = {
  target: "mpv",
  launchId: "a",
  startAtSec: 522,
  browser: { phase: "preparing", seekable: false, readyRanges: null },
}

const directProbe = {
  mode: "direct",
  url: "/api/stream/a/direct",
  subtitles: [],
  fonts: [],
  audioTracks: [{ id: "0", default: true }],
  seekable: true,
  readyRanges: [{ start: 0, end: 1560 }],
  startAtSec: 522,
}

const posted = (url: string) => calls.filter((c) => c.url === url && c.body).map((c) => c.body!)
const reports = () => posted("/api/stream/report")
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  calls = []
  playback = { target: "mpv" }
  probe = () => Response.json(directProbe)
  apiFetch.mockReset()
  apiFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined
    calls.push({ url, body })
    if (url === "/api/status") {
      return Response.json({
        shows: [],
        channels: [],
        policy: { ...DEFAULT_POLICY, tmdbKeySet: false },
        runtime: { running: true, nowPlaying: { launchId: "a", playerStarted: true } },
        playback,
      })
    }
    if (url === "/api/playback") return Response.json(pendingStatus)
    if (url === "/api/stream/probe") return probe()
    if (url.startsWith("/api/stream/commands")) return Response.json({ commands: [] })
    return Response.json({ ok: true })
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** jsdom has no media pipeline: the element's state is set by hand. */
function fakeVideo() {
  const video = document.createElement("video")
  const state = { paused: true, currentTime: 0 }
  Object.defineProperties(video, {
    paused: { get: () => state.paused },
    readyState: { get: () => 4 },
    duration: { get: () => 1560 },
    currentTime: {
      get: () => state.currentTime,
      set: (value: number) => {
        state.currentTime = value
      },
    },
  })
  const order: string[] = []
  video.load = () => {
    order.push("load")
  }
  video.play = async () => {
    state.paused = false
  }
  video.pause = () => {
    state.paused = true
  }
  return { video, order, state }
}

async function tapped() {
  const controller = createWatchController()
  const media = fakeVideo()
  controller.setVideo(media.video)
  await controller.refresh()
  calls = []
  controller.take()
  // Synchronously, inside the tap.
  expect(media.order).toEqual(["load"])
  await flush()
  await flush()
  return { controller, ...media }
}

describe("Watch here instead", () => {
  it("takes over, probes, starts at Peak's position and commits on playing", async () => {
    const { controller, video, state } = await tapped()
    expect(posted("/api/playback")).toEqual([{ target: "browser", device: expect.any(String) }])
    expect(posted("/api/stream/probe")[0]).toMatchObject({ launchId: "a", maxAudioChannels: 2 })
    expect(video.getAttribute("src")).toBe("/api/stream/a/direct")
    expect(reports()).toEqual([expect.objectContaining({ buffering: true, position: 522 })])

    video.dispatchEvent(new Event("loadedmetadata"))
    expect(state.currentTime).toBe(522)
    // Playing before the start seek lands is the wrong place: it doesn't count.
    video.dispatchEvent(new Event("playing"))
    expect(controller.getSnapshot().model.session.kind).toBe("starting")

    video.dispatchEvent(new Event("seeked"))
    await flush()
    expect(controller.getSnapshot().model.session.kind).toBe("watching")
    expect(reports().at(-1)).toMatchObject({ buffering: false, position: 522 })
  })

  it("reports a failure while Peak still plays, which cancels the takeover", async () => {
    probe = () => Response.json({ error: "Probe failed", code: "probe_failed" }, { status: 502 })
    const { controller } = await tapped()
    expect(controller.getSnapshot().model.session).toMatchObject({ kind: "failed", code: "probe_failed" })
    expect(reports()).toEqual([{ action: "failed", launchId: "a" }])
  })

  it("tries again after a failure, when the server no longer names a launch", async () => {
    probe = () => Response.json({ error: "Probe failed", code: "probe_failed" }, { status: 502 })
    const { controller } = await tapped()
    controller.applyStatus({ target: "mpv" })
    probe = () => Response.json(directProbe)
    controller.take()
    await flush()
    await flush()
    expect(posted("/api/stream/probe")).toHaveLength(2)
    expect(controller.getSnapshot().model.session).toMatchObject({ kind: "starting", prepared: true })
  })

  it("does not report a failure while this browser holds playback: Peak would skip", async () => {
    playback = { ...pendingStatus, target: "browser", device: "linux" }
    apiFetch.mockImplementation(
      (
        (original) =>
        async (url: string, init?: RequestInit) => {
          if (url === "/api/playback") return Response.json(playback)
          if (url === "/api/player") return Response.json({ playback: { position: 600 } })
          return original(url, init)
        }
      )(apiFetch.getMockImplementation()!),
    )
    probe = () => Response.json({ error: "x", code: "hls_failed" }, { status: 502 })
    const { controller } = await tapped()
    expect(controller.getSnapshot().model.session).toMatchObject({ kind: "failed", held: true })
    expect(reports()).toEqual([])
  })

  it("ignores a poll answered late, from before the player got going", async () => {
    const { controller, video } = await tapped()
    const serve = apiFetch.getMockImplementation()!
    let answer = () => {}
    apiFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url !== "/api/status") return serve(url, init)
      // Read now, while still preparing; delivered later.
      playback = { ...pendingStatus, target: "browser", device: "linux" }
      const old = await serve(url, init)
      await new Promise<void>((resolve) => (answer = resolve))
      return old
    })
    const device = posted("/api/playback")[0].device as string
    const stale = controller.refresh()
    await flush()
    video.dispatchEvent(new Event("loadedmetadata"))
    video.dispatchEvent(new Event("seeked"))
    const ready = { phase: "ready" as const, seekable: false, readyRanges: null }
    controller.applyStatus({ target: "browser", device, launchId: "a", browser: ready })
    answer()
    await stale
    expect(controller.getSnapshot().model.session).toEqual({ kind: "watching", launchId: "a", confirmed: true })
  })

  it("at the end of an episode reports it, then plays whatever Peak picks next", async () => {
    const { controller, video } = await tapped()
    const device = posted("/api/playback")[0].device as string
    video.dispatchEvent(new Event("loadedmetadata"))
    video.dispatchEvent(new Event("seeked"))
    const browser = { phase: "ready" as const, seekable: false, readyRanges: null }
    controller.applyStatus({ target: "browser", device, launchId: "a", browser })
    calls = []
    video.dispatchEvent(new Event("ended"))
    await flush()
    expect(reports()).toEqual([{ action: "ended", launchId: "a" }])

    const next = { phase: "preparing" as const, seekable: false, readyRanges: null }
    controller.applyStatus({ target: "browser", device, launchId: "b", startAtSec: 0, browser: next })
    await flush()
    expect(posted("/api/stream/probe")).toEqual([expect.objectContaining({ launchId: "b" })])
  })

  it("Play with TV mode off starts it, and takes over once Peak has the episode", async () => {
    let running = false
    const serve = apiFetch.getMockImplementation()!
    apiFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === "/api/tv") running = true
      if (url !== "/api/status") return serve(url, init)
      calls.push({ url, body: undefined })
      return Response.json({
        shows: [],
        policy: DEFAULT_POLICY,
        runtime: { running, nowPlaying: running ? { launchId: "a", playerStarted: true } : null },
        playback,
      })
    })
    const controller = createWatchController()
    controller.setVideo(fakeVideo().video)
    await controller.refresh()
    controller.take()
    await flush()
    expect(posted("/api/tv")).toEqual([{ action: "start" }])
    expect(posted("/api/playback")).toEqual([])
    await controller.refresh()
    await flush()
    expect(posted("/api/playback")).toEqual([expect.objectContaining({ target: "browser" })])
    expect(posted("/api/stream/probe")).toHaveLength(1)
  })

  it("cancel gives the picture back to Peak", async () => {
    const { controller } = await tapped()
    calls = []
    await controller.cancel()
    expect(posted("/api/playback")).toEqual([{ target: "mpv" }])
    expect(controller.getSnapshot().model.session.kind).toBe("none")
  })
})

describe("switching to a styled subtitle track", () => {
  const track = (id: string, isDefault = false) => ({
    id,
    lang: "eng",
    default: isDefault,
    format: "ass",
    url: `/api/stream/a/hls/source/subtitle/${id}.ass`,
  })

  /** Track 3 is on screen; track 4 is picked and its renderer hasn't answered. */
  async function picked() {
    const files: Record<string, string> = {
      "/api/stream/a/hls/source/subtitle/3.ass": "styled 3",
      "/api/stream/a/hls/source/subtitle/4.ass": "styled 4",
      "/api/stream/a/hls/subtitle4.m3u8": "#EXTM3U\n#EXTINF:1560,\nsubtitle4/segment0.vtt\n",
      "/api/stream/a/hls/subtitle4/segment0.vtt": "WEBVTT\n\n00:00.000 --> 20:00.000\nplain 4\n",
    }
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => new Response(files[url] ?? "", { status: url in files ? 200 : 404 })),
    )
    assReady.mockReset()
    assReady.mockResolvedValue(undefined)
    probe = () => Response.json({ ...directProbe, subtitles: [track("3", true), track("4")] })
    const media = await tapped()
    const box = document.createElement("div")
    box.append(media.video)
    const { controller } = media
    controller.chooseSubtitle("3")
    await vi.waitFor(() => expect(controller.getSnapshot().subtitleLoad).toBeNull())

    let settle = { resolve: () => {}, reject: () => {} }
    assReady.mockImplementationOnce(
      () => new Promise<void>((resolve, reject) => (settle = { resolve, reject: () => reject(new Error("no")) })),
    )
    controller.chooseSubtitle("4")
    await vi.waitFor(() => expect(styled(box)).toContain("styled 4"))
    return { controller, box, ready: () => settle.resolve(), fail: () => settle.reject() }
  }
  const styled = (box: HTMLElement) => [...box.querySelectorAll("canvas")].map((c) => c.dataset.subs)
  const plain = (box: HTMLElement) => box.querySelector(".w-subtitle")?.textContent

  it("keeps the current subtitles until the new track is ready", async () => {
    const { controller, box, ready } = await picked()
    expect(controller.getSnapshot()).toMatchObject({ subtitleId: "4", subtitleLoad: "loading" })
    expect(styled(box)).toContain("styled 3")

    ready()
    await flush()
    expect(controller.getSnapshot()).toMatchObject({ subtitleId: "4", subtitleLoad: null })
    expect(styled(box)).toEqual(["styled 4"])
  })

  it("falls back to the plain version when the styled one fails, and says so for a few seconds", async () => {
    const { controller, box, fail } = await picked()
    vi.useFakeTimers()
    fail()
    await vi.advanceTimersByTimeAsync(100)
    expect(controller.getSnapshot()).toMatchObject({ subtitleId: "4", subtitleLoad: "failed", notice: null })
    expect(styled(box)).toEqual([])
    expect(plain(box)).toBe("plain 4")

    await vi.advanceTimersByTimeAsync(5000)
    expect(controller.getSnapshot().subtitleLoad).toBeNull()
    expect(plain(box)).toBe("plain 4")
  })

  it("gives up on a renderer that never answers", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true })
    const { controller, box } = await picked()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(controller.getSnapshot().subtitleLoad).toBe("failed")
    expect(plain(box)).toBe("plain 4")
  })

  it("forgets a track that is still loading when subtitles are turned off", async () => {
    const { controller, box, ready } = await picked()
    controller.chooseSubtitle(null)
    ready()
    await flush()
    expect(controller.getSnapshot()).toMatchObject({ subtitleId: null, subtitleLoad: null })
    expect(styled(box)).toEqual([])
  })
})
