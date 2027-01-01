import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  probeLaunch,
  proxyHls,
  recordBrowserLaunch,
  resetBrowserPlayback,
  setPlaybackHolder,
} from "@/lib/browser-playback"
import { stremioHlsApi } from "@/lib/hls-source"
import {
  setLegacyFfmpegPathForTest,
  setLegacySubtitleExtractor,
} from "@/lib/legacy-subtitles"

vi.mock("@/lib/log", () => ({ logEvent: () => undefined }))

const HASH = "a".repeat(40)
const PLAY = `http://127.0.0.1:11470/${HASH}/0`
const CAPS = {
  formats: ["mp4"],
  videoCodecs: ["h264"],
  audioCodecs: ["aac"],
  maxAudioChannels: 2,
}

const LEGACY_STREAMS = [
  { codec_type: "video", codec_name: "h264", stream: 0, size: [1280, 720] },
  { codec_type: "audio", codec_name: "aac", stream: 1, lang: "jpn" },
  { codec_type: "subtitle", codec_name: "ass", stream: 3, lang: "eng" },
  { codec_type: "subtitle", codec_name: "subrip", stream: 4, lang: "eng" },
]

function legacyFetch(extra?: (href: string) => Response | undefined) {
  return vi.fn(async (url: string) => {
    const href = String(url)
    const hit = extra?.(href)
    if (hit) return hit
    if (href.includes("/hlsv2/probe")) return new Response("", { status: 500 })
    if (href.includes("/probe?url=")) {
      return Response.json({
        container: "matroska",
        duration: 60_000,
        streams: LEGACY_STREAMS,
      })
    }
    if (href.endsWith("/master.m3u8")) {
      return new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nstream-0.m3u8\n")
    }
    if (href.includes("/subs-eng.m3u8")) return new Response("", { status: 200 })
    return new Response("no", { status: 404 })
  })
}

beforeEach(() => {
  resetBrowserPlayback()
  setPlaybackHolder("browser", "iphone")
  recordBrowserLaunch({ launchId: "launch-1", playUrl: PLAY })
})

afterEach(() => {
  resetBrowserPlayback()
  vi.unstubAllGlobals()
})

describe("legacy embedded subtitles", () => {
  it("lists each text track as WebVTT and serves the cached extract", async () => {
    const extract = vi.fn(async (_input: string, ordinal: number) => {
      return `WEBVTT\n\n00:00:01.000 --> 00:00:02.000\ntrack ${ordinal}\n`
    })
    setLegacySubtitleExtractor(extract)
    const fetchMock = legacyFetch()
    vi.stubGlobal("fetch", fetchMock)

    const result = await probeLaunch("launch-1", CAPS)
    expect(stremioHlsApi()).toBe("legacy")
    expect(result.subtitles).toEqual([
      expect.objectContaining({
        id: "3",
        lang: "eng",
        format: "vtt",
        url: "/api/stream/launch-1/hls/subtitle3.vtt",
      }),
      expect.objectContaining({
        id: "4",
        lang: "eng",
        format: "vtt",
        url: "/api/stream/launch-1/hls/subtitle4.vtt",
      }),
    ])
    expect(extract).toHaveBeenCalledWith(PLAY, 0)
    expect(extract).toHaveBeenCalledWith(PLAY, 1)
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes("subs-eng"))).toBe(false)

    const first = await proxyHls(new Request("http://127.0.0.1:3847/sub"), "launch-1", "subtitle3.vtt")
    expect(first.status).toBe(200)
    expect(first.headers.get("Content-Type")).toContain("text/vtt")
    expect(await first.text()).toContain("track 0")

    const second = await proxyHls(new Request("http://127.0.0.1:3847/sub"), "launch-1", "subtitle4.vtt")
    expect(await second.text()).toContain("track 1")
    expect(extract).toHaveBeenCalledTimes(2)
  })

  it("omits a track when the extract is empty and never lists the empty upstream playlist", async () => {
    setLegacySubtitleExtractor(async (_input, ordinal) => (ordinal === 0 ? "" : "WEBVTT\n\nkept\n"))
    const fetchMock = legacyFetch()
    vi.stubGlobal("fetch", fetchMock)

    const result = await probeLaunch("launch-1", CAPS)
    expect(result.subtitles.map((sub) => sub.id)).toEqual(["4"])
    expect(result.subtitles[0]?.url).toBe("/api/stream/launch-1/hls/subtitle4.vtt")
    expect(result.subtitles.every((sub) => sub.url.length > 0)).toBe(true)

    const missing = await proxyHls(new Request("http://127.0.0.1:3847/sub"), "launch-1", "subtitle3.vtt")
    expect(missing.status).toBe(404)
    expect(await missing.text()).not.toBe("")

    const served = await proxyHls(new Request("http://127.0.0.1:3847/sub"), "launch-1", "subtitle4.vtt")
    expect(served.status).toBe(200)
    expect((await served.text()).trim().length).toBeGreaterThan(0)

    const upstream = await proxyHls(new Request("http://127.0.0.1:3847/sub"), "launch-1", "subs-eng.m3u8")
    expect(upstream.status).toBe(400)
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes("subs-eng"))).toBe(false)
  })

  it("omits subtitles when ffmpeg is missing", async () => {
    setLegacyFfmpegPathForTest(null)
    const fetchMock = legacyFetch()
    vi.stubGlobal("fetch", fetchMock)
    const result = await probeLaunch("launch-1", CAPS)
    expect(result.subtitles).toEqual([])
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes("subs-"))).toBe(false)
  })

  it("leaves hlsv2 subtitle URLs unchanged", async () => {
    const extract = vi.fn(async () => "WEBVTT\n")
    setLegacySubtitleExtractor(extract)
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const href = String(url)
        if (href.includes("/hlsv2/probe")) {
          return Response.json({
            format: { name: "matroska", duration: "40" },
            streams: [
              { track: "video", codec: "hevc" },
              { track: "audio", codec: "aac", channels: 2 },
              { id: 3, track: "subtitle", codec: "subrip", language: "eng" },
            ],
          })
        }
        if (href.includes("master.m3u8")) return new Response("#EXTM3U\n#EXT-X-ENDLIST\n")
        return new Response("no", { status: 404 })
      }),
    )
    const result = await probeLaunch("launch-1", CAPS)
    expect(stremioHlsApi()).toBe("hlsv2")
    expect(result.subtitles).toEqual([
      expect.objectContaining({
        id: "3",
        format: "srt",
        url: "/api/stream/launch-1/hls/subtitle3.m3u8",
      }),
    ])
    expect(extract).not.toHaveBeenCalled()
  })
})
