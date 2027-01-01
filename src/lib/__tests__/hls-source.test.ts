import { afterEach, describe, expect, it, vi } from "vitest"
import {
  probeLaunch,
  proxyHls,
  recordBrowserLaunch,
  resetBrowserPlayback,
  rewritePlaylist,
  setPlaybackHolder,
} from "@/lib/browser-playback"
import {
  browserHlsSource,
  legacyHlsUrl,
  normalizeLegacyProbe,
  resetStremioHlsDetection,
  setBrowserHlsSource,
  stremioHlsApi,
  type BrowserHlsSource,
} from "@/lib/hls-source"

vi.mock("@/lib/log", () => ({ logEvent: () => undefined }))

const HASH = "a".repeat(40)
const PLAY = `http://127.0.0.1:11470/${HASH}/0`
const CAPS = {
  formats: ["mp4"],
  videoCodecs: ["h264"],
  audioCodecs: ["aac"],
  maxAudioChannels: 2,
}

afterEach(() => {
  setBrowserHlsSource(null)
  resetBrowserPlayback()
  resetStremioHlsDetection()
  vi.unstubAllGlobals()
})

describe("HLS source seam", () => {
  it("defaults to Stremio", () => {
    expect(browserHlsSource().id).toBe("stremio")
  })

  it("lets a replacement source probe without changing routes", async () => {
    resetBrowserPlayback()
    setPlaybackHolder("browser", "iphone")
    recordBrowserLaunch({
      launchId: "launch-1",
      playUrl: "http://127.0.0.1:11470/" + "a".repeat(40) + "/0",
    })
    const fake: BrowserHlsSource = {
      id: "ffmpeg",
      probe: async () => ({
        format: { name: "matroska", duration: 12 },
        streams: [
          { track: "video", codec: "hevc" },
          { track: "audio", codec: "aac", channels: 2 },
        ],
      }),
      start: async () => "#EXTM3U\n#EXT-X-ENDLIST\n",
      fetchFile: async () => new Response("#EXTM3U\n#EXT-X-ENDLIST\n"),
      pathFromPlaylistRef: (raw) => raw,
    }
    setBrowserHlsSource(fake)
    const result = await probeLaunch("launch-1", CAPS)
    expect(result.mode).toBe("hls")
    expect(result.url).toBe("/api/stream/launch-1/hls/master.m3u8")
    expect(result.readyRanges).toBeNull()
  })
})

describe("legacy Stremio HLS fallback", () => {
  it("normalizes the legacy probe shape and millisecond duration", () => {
    expect(
      normalizeLegacyProbe({
        container: "matroska",
        duration: 120_000,
        streams: [
          { codec_type: "video", codec_name: "hevc", stream: 0, size: [1920, 1080] },
          { codec_type: "audio", codec_name: "aac", stream: 1, lang: "jpn", default: true },
        ],
      }),
    ).toMatchObject({
      format: { name: "matroska", duration: 120 },
      streams: [
        { id: 0, track: "video", codec: "hevc" },
        { id: 1, track: "audio", codec: "aac", language: "jpn", default: true },
      ],
    })
  })

  it("maps torrent and generic media onto the legacy routes", () => {
    expect(legacyHlsUrl(PLAY, "master.m3u8")).toBe(`http://127.0.0.1:11470/${HASH}/0/master.m3u8`)
    expect(legacyHlsUrl(PLAY, "stream-q-720/100.ts")).toBe(`http://127.0.0.1:11470/${HASH}/0/stream-q-720/100.ts`)
    const file = "http://127.0.0.1:3847/api/stream/launch-1/file?k=abc"
    expect(legacyHlsUrl(file, "stream-1.m3u8")).toBe(
      `http://127.0.0.1:11470/url/${encodeURIComponent(file)}/stream-1.m3u8`,
    )
  })

  it("falls back when hlsv2 is missing and caches that choice", async () => {
    resetBrowserPlayback()
    setPlaybackHolder("browser", "iphone")
    recordBrowserLaunch({ launchId: "launch-1", playUrl: PLAY, startAtSec: 36 })
    const fetchMock = vi.fn(async (url: string) => {
      const href = String(url)
      if (href.includes("/hlsv2/probe")) return new Response("", { status: 500 })
      if (href.includes("/probe?url=")) {
        return Response.json({
          container: "matroska",
          duration: 1_374_000,
          streams: [
            { codec_type: "video", codec_name: "hevc", stream: 0, size: [1920, 1080] },
            { codec_type: "audio", codec_name: "aac", stream: 1, lang: "jpn" },
            { codec_type: "audio", codec_name: "aac", stream: 2, lang: "eng" },
          ],
        })
      }
      if (href.endsWith("/stream-q-720.m3u8")) {
        return new Response("#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:6,\nstream-q-720/0.ts\n#EXT-X-ENDLIST\n")
      }
      return new Response("no", { status: 404 })
    })
    vi.stubGlobal("fetch", fetchMock)

    const result = await probeLaunch("launch-1", CAPS)
    expect(stremioHlsApi()).toBe("legacy")
    expect(result.mode).toBe("hls")
    expect(result.seekable).toBe(true)
    expect(result.startAtSec).toBe(36)
    expect(result.audioTracks.map((track) => track.id)).toEqual(["1", "2"])
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes("/hlsv2/probe"))).toBe(true)
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes("/probe?url="))).toBe(true)

    const master = rewritePlaylist(
      "#EXTM3U\n#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=2500000\nstream-q-720.m3u8\n",
      "launch-1",
      "master.m3u8",
    )
    expect(master).toContain("/api/stream/launch-1/hls/stream-q-720.m3u8")

    const media = rewritePlaylist(
      `#EXTM3U\n#EXTINF:6,\nhttp://127.0.0.1:11470/${HASH}/0/stream-q-720/0.ts\n`,
      "launch-1",
      "stream-q-720.m3u8",
    )
    expect(media).toContain("/api/stream/launch-1/hls/stream-q-720/0.ts")
    expect(media).not.toContain("11470")

    fetchMock.mockClear()
    await probeLaunch("launch-1", CAPS)
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes("/hlsv2/"))).toBe(false)
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes("/probe?url="))).toBe(true)
  })

  it("keeps hlsv2 when that probe answers", async () => {
    resetBrowserPlayback()
    setPlaybackHolder("browser", "iphone")
    recordBrowserLaunch({ launchId: "launch-1", playUrl: PLAY })
    const fetchMock = vi.fn(async (url: string) => {
      const href = String(url)
      if (href.includes("/hlsv2/probe")) {
        return Response.json({
          format: { name: "matroska", duration: "40" },
          streams: [
            { track: "video", codec: "hevc" },
            { track: "audio", codec: "aac", channels: 2 },
          ],
        })
      }
      if (href.includes("/hlsv2/") && href.includes("master.m3u8")) {
        return new Response("#EXTM3U\n#EXT-X-ENDLIST\n")
      }
      return new Response("no", { status: 404 })
    })
    vi.stubGlobal("fetch", fetchMock)
    const result = await probeLaunch("launch-1", CAPS)
    expect(stremioHlsApi()).toBe("hlsv2")
    expect(result.mode).toBe("hls")
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes("/probe?url="))).toBe(false)
  })

  it("proxies a legacy segment to the torrent route", async () => {
    resetBrowserPlayback()
    setPlaybackHolder("browser", "iphone")
    recordBrowserLaunch({ launchId: "launch-1", playUrl: PLAY })
    const fetchMock = vi.fn(async (url: string) => {
      const href = String(url)
      if (href.includes("/hlsv2/probe")) return new Response("", { status: 500 })
      if (href.includes("/probe?url=")) {
        return Response.json({
          container: "matroska",
          duration: 60_000,
          streams: [
            { codec_type: "video", codec_name: "hevc", stream: 0, size: [1280, 720] },
            { codec_type: "audio", codec_name: "aac", stream: 1 },
          ],
        })
      }
      if (href.endsWith("/stream-q-720.m3u8")) {
        return new Response("#EXTM3U\n#EXT-X-ENDLIST\n")
      }
      if (href.endsWith("/stream-q-720/3.ts")) return new Response("ts-bytes", { status: 200 })
      return new Response("no", { status: 404 })
    })
    vi.stubGlobal("fetch", fetchMock)
    await probeLaunch("launch-1", CAPS)
    const master = await proxyHls(new Request("http://127.0.0.1:3847/master"), "launch-1", "master.m3u8")
    expect(await master.text()).toContain("/api/stream/launch-1/hls/stream-q-720.m3u8")
    const res = await proxyHls(new Request("http://127.0.0.1:3847/seg"), "launch-1", "stream-q-720/3.ts")
    expect(res.status).toBe(200)
    expect(await res.text()).toBe("ts-bytes")
    expect(fetchMock.mock.calls.some((call) => String(call[0]) === `http://127.0.0.1:11470/${HASH}/0/stream-q-720/3.ts`)).toBe(
      true,
    )
  })
})
