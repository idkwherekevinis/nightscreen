/** @vitest-environment jsdom */

import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Watch } from "@/components/watch/watch"
import { DEFAULT_STORE } from "@/lib/types"
import { ownDevice } from "@/lib/watch/state"

const apiFetch = vi.fn()
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  apiFetch: (...args: unknown[]) => apiFetch(...args),
}))

const SLOW = "peak’s waiting on this source — it may be slow or dead"

let root: Root
let host: HTMLDivElement
let video: HTMLVideoElement
let paused: boolean

const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
const fire = (...types: string[]) =>
  act(async () => types.forEach((type) => void video.dispatchEvent(new Event(type))))
const spinner = () => host.querySelector(".w-stage .w-spinner")
const button = (name: string) =>
  [...host.querySelectorAll("button")].find((b) => (b.ariaLabel ?? b.textContent) === name) as HTMLButtonElement

/** Takes over from Peak and plays until the first frames are on screen. */
beforeEach(async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  // jsdom has no media pipeline: the element's state is set by hand.
  paused = true
  const media = HTMLMediaElement.prototype
  vi.spyOn(media, "paused", "get").mockImplementation(() => paused)
  vi.spyOn(media, "readyState", "get").mockReturnValue(4)
  vi.spyOn(media, "load").mockImplementation(() => {})
  vi.spyOn(media, "play").mockImplementation(async function (this: HTMLMediaElement) {
    paused = false
    this.dispatchEvent(new Event("play"))
  })
  vi.spyOn(media, "pause").mockImplementation(function (this: HTMLMediaElement) {
    paused = true
    this.dispatchEvent(new Event("pause"))
  })

  const device = ownDevice(navigator.userAgent, navigator.maxTouchPoints)
  const browser = { phase: "ready", seekable: true, readyRanges: null }
  let playback: object = { target: "mpv", launchId: "a" }
  const nowPlaying = { showId: "s", showName: "Vinland Saga", label: "S2E3", launchId: "a", playerStarted: true }
  apiFetch.mockImplementation(async (url: string) => {
    if (url === "/api/status") {
      const runtime = { ...DEFAULT_STORE.runtime, running: true, nowPlaying }
      return Response.json({ ...DEFAULT_STORE, runtime, playback })
    }
    if (url === "/api/playback") {
      playback = { target: "browser", device, launchId: "a", browser }
      return Response.json(playback)
    }
    if (url === "/api/stream/probe") {
      return Response.json({
        mode: "direct",
        url: "/api/stream/a/direct",
        subtitles: [],
        fonts: [],
        audioTracks: [],
        seekable: true,
        readyRanges: null,
        startAtSec: 0,
      })
    }
    if (url.startsWith("/api/stream/commands")) return Response.json({ commands: [] })
    if (url.startsWith("/api/lineup")) return Response.json({ channelId: null, revision: 1, entries: [], reserve: [] })
    if (url === "/api/player") return Response.json({ playback: null })
    return Response.json({ ok: true })
  })

  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root.render(createElement(Watch)))
  await advance(0)
  video = host.querySelector("video")!
  await act(async () => button("Watch here instead").click())
  await advance(0)
  await fire("loadedmetadata", "playing")
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe("while the video buffers", () => {
  it("shows a spinner, says the source is slow after 15 seconds, and clears both when frames play", async () => {
    expect(button("Pause")).toBeDefined()
    expect(spinner()).toBeNull()

    await fire("waiting")
    expect(spinner()).not.toBeNull()
    await advance(14_900)
    expect(host.textContent).not.toContain(SLOW)
    await advance(100)
    expect(host.textContent).toContain(SLOW)
    expect(spinner()).not.toBeNull()

    await fire("playing")
    expect(spinner()).toBeNull()
    expect(host.textContent).not.toContain(SLOW)
  })

  it("counts each stall from zero", async () => {
    await fire("waiting")
    await advance(10_000)
    await fire("playing")
    await fire("waiting")
    await advance(10_000)
    expect(spinner()).not.toBeNull()
    expect(host.textContent).not.toContain(SLOW)
  })

  it("leaves the controls working, and pausing takes the spinner away", async () => {
    await fire("waiting")
    await act(async () => button("Pause").click())
    expect(paused).toBe(true)
    expect(spinner()).toBeNull()
    await act(async () => button("Play").click())
    expect(spinner()).not.toBeNull()
  })
})
