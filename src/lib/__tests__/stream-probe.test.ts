import fs from "fs"
import os from "os"
import path from "path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  playbackStatusPayload,
  probeLaunch,
  recordBrowserLaunch,
  resetBrowserPlayback,
  restartHlsAudio,
  setPlaybackHolder,
} from "@/lib/browser-playback"

vi.mock("@/lib/log", () => ({ logEvent: () => undefined }))

const HASH = "a".repeat(40)
const PLAY = `http://127.0.0.1:11470/${HASH}/0`
const CAPS = {
  formats: ["mp4"],
  videoCodecs: ["h264"],
  audioCodecs: ["aac"],
  maxAudioChannels: 2,
}

beforeEach(() => {
  resetBrowserPlayback()
  setPlaybackHolder("browser", "iphone")
})

afterEach(() => {
  resetBrowserPlayback()
  vi.unstubAllGlobals()
})

describe("probe seekable and ready ranges", () => {
  it("marks a direct stream seekable and leaves ready ranges unknown", async () => {
    recordBrowserLaunch({ launchId: "launch-1", playUrl: PLAY })
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (String(url).includes("/hlsv2/probe")) {
          return Response.json({
            format: { name: "mp4", duration: "100" },
            streams: [
              { track: "video", codec: "h264" },
              { track: "audio", codec: "aac", channels: 2 },
            ],
          })
        }
        if (init?.method === "HEAD") {
          return new Response(null, { headers: { "Accept-Ranges": "bytes" } })
        }
        return new Response(null, { status: 404 })
      }),
    )
    const result = await probeLaunch("launch-1", CAPS)
    expect(result.mode).toBe("direct")
    expect(result.seekable).toBe(true)
    expect(result.readyRanges).toBeNull()
    expect(result.startAtSec).toBe(0)
    expect(playbackStatusPayload().browser).toMatchObject({
      phase: "preparing",
      mode: "direct",
      seekable: true,
      readyRanges: null,
    })
  })

  it("reports a local file's full ready range when duration is known", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-probe-"))
    const file = path.join(dir, "ep.mp4")
    fs.writeFileSync(file, "video")
    recordBrowserLaunch({ launchId: "launch-local", playUrl: file, local: true })
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("/hlsv2/probe")) {
          return Response.json({
            format: { name: "mp4", duration: 90 },
            streams: [
              { track: "video", codec: "h264" },
              { track: "audio", codec: "aac", channels: 2 },
            ],
          })
        }
        return new Response(null, { status: 404 })
      }),
    )
    const result = await probeLaunch("launch-local", CAPS)
    expect(result.mode).toBe("direct")
    expect(result.seekable).toBe(true)
    expect(result.readyRanges).toEqual([{ start: 0, end: 90 }])
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it("says HLS ready ranges are unknown rather than guessing", async () => {
    recordBrowserLaunch({ launchId: "launch-1", playUrl: PLAY })
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const href = String(url)
        if (href.includes("/hlsv2/probe")) {
          return Response.json({
            format: { name: "matroska", duration: "100" },
            streams: [
              { track: "video", codec: "hevc" },
              { track: "audio", codec: "aac", channels: 2 },
            ],
          })
        }
        if (href.includes("master.m3u8")) {
          return new Response("#EXTM3U\nvideo0.m3u8\n", { status: 200 })
        }
        if (href.includes("video0.m3u8")) {
          return new Response("#EXTM3U\n#EXT-X-ENDLIST\n", { status: 200 })
        }
        return new Response("no", { status: 404 })
      }),
    )
    const result = await probeLaunch("launch-1", CAPS)
    expect(result.mode).toBe("hls")
    expect(result.seekable).toBe(true)
    expect(result.readyRanges).toBeNull()
    expect(result.startAtSec).toBe(0)
  })

  it("always returns startAtSec so the client can seek and place the scrubber", async () => {
    recordBrowserLaunch({ launchId: "launch-1", playUrl: PLAY, startAtSec: 120 })
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const href = String(url)
        if (href.includes("/hlsv2/probe")) {
          return Response.json({
            format: { name: "matroska", duration: "400" },
            streams: [
              { track: "video", codec: "hevc" },
              { track: "audio", codec: "aac", channels: 2 },
              { id: 3, track: "subtitle", codec: "subrip", language: "eng" },
              { id: 4, track: "subtitle", codec: "hdmv_pgs_subtitle" },
            ],
          })
        }
        if (href.includes("master.m3u8")) return new Response("#EXTM3U\n#EXT-X-ENDLIST\n", { status: 200 })
        return new Response("no", { status: 404 })
      }),
    )
    const result = await probeLaunch("launch-1", CAPS)
    expect(result.startAtSec).toBe(120)
    expect(result.subtitles).toEqual([
      expect.objectContaining({
        id: "3",
        format: "srt",
        url: "/api/stream/launch-1/hls/subtitle3.m3u8",
      }),
    ])
  })
})

describe("HLS audio restart", () => {
  it("restarts conversion at the current position and returns to preparing", async () => {
    recordBrowserLaunch({ launchId: "launch-1", playUrl: PLAY })
    const fetchMock = vi.fn(async (url: string) => {
      const href = String(url)
      if (href.includes("/hlsv2/probe")) {
        return Response.json({
          format: { name: "matroska", duration: "100" },
          streams: [
            { track: "video", codec: "hevc" },
            { id: 1, track: "audio", codec: "aac", channels: 2, language: "jpn" },
            { id: 2, track: "audio", codec: "aac", channels: 2, language: "eng" },
          ],
        })
      }
      if (href.includes("master.m3u8")) return new Response("#EXTM3U\n#EXT-X-ENDLIST\n", { status: 200 })
      return new Response("no", { status: 404 })
    })
    vi.stubGlobal("fetch", fetchMock)
    await probeLaunch("launch-1", CAPS)
    const { noteBrowserHeartbeat } = await import("@/lib/browser-playback")
    noteBrowserHeartbeat({
      launchId: "launch-1",
      position: 44,
      duration: 100,
      paused: false,
      buffering: false,
    })
    const restarted = await restartHlsAudio("launch-1", "2")
    expect(restarted.mode).toBe("hls")
    expect(restarted.startAtSec).toBe(44)
    expect(playbackStatusPayload()).toMatchObject({
      startAtSec: 44,
      browser: { phase: "preparing", mode: "hls" },
    })
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes("audioStream=2"))).toBe(true)
  })
})
