import { execFileSync } from "child_process"
import fs from "fs"
import os from "os"
import path from "path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  probeLaunch,
  proxyHls,
  recordBrowserLaunch,
  resetBrowserPlayback,
  setPlaybackHolder,
} from "@/lib/browser-playback"
import {
  setEmbeddedMediaAvailable,
  setEmbeddedMediaTools,
  type EmbeddedMediaTools,
  type MediaStream,
} from "@/lib/embedded-media"
import { findMediaBinary } from "@/lib/platform"
import { stremioHlsApi } from "@/lib/hls-source"

vi.mock("@/lib/log", () => ({ logEvent: () => undefined }))

const HASH = "a".repeat(40)
const PLAY = `http://127.0.0.1:11470/${HASH}/0`
const CAPS = {
  formats: ["mp4"],
  videoCodecs: ["h264"],
  audioCodecs: ["aac"],
  maxAudioChannels: 2,
}

const ASS = "[Script Info]\nScriptType: v4.00+\n\n[Events]\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,Hello\n"
const VTT = "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi\n"
const FONT = Buffer.from("OTTO-font-bytes")

const STREAMS: MediaStream[] = [
  { index: 0, codec_type: "video", codec_name: "h264" },
  { index: 1, codec_type: "audio", codec_name: "aac" },
  { index: 2, codec_type: "subtitle", codec_name: "ass" },
  { index: 3, codec_type: "subtitle", codec_name: "subrip" },
  {
    index: 4,
    codec_type: "attachment",
    codec_name: "ttf",
    tags: { filename: "Anime.ttf", mimetype: "application/x-truetype-font" },
  },
]

function stubTools(overrides: Partial<EmbeddedMediaTools> = {}): EmbeddedMediaTools {
  const tools: EmbeddedMediaTools = {
    probeStreams: async () => STREAMS,
    extractAss: async () => ASS,
    extractVtt: async () => VTT,
    dumpFont: async () => FONT,
    ...overrides,
  }
  setEmbeddedMediaTools(tools)
  return tools
}

function hlsv2Fetch() {
  return vi.fn(async (url: string) => {
    const href = String(url)
    if (href.includes("/hlsv2/probe")) {
      return Response.json({
        format: { name: "matroska", duration: "40" },
        streams: [
          { id: 0, track: "video", codec: "h264" },
          { id: 1, track: "audio", codec: "aac", channels: 2 },
          { id: 2, track: "subtitle", codec: "ass", language: "eng" },
          { id: 3, track: "subtitle", codec: "subrip", language: "eng" },
        ],
      })
    }
    if (href.includes("master.m3u8")) return new Response("#EXTM3U\n#EXT-X-ENDLIST\n")
    if (href.includes("/source/subtitle/") || href.includes("/source/attachment/")) {
      return new Response("Error: Cannot parse path", { status: 500 })
    }
    return new Response("no", { status: 404 })
  })
}

function legacyFetch() {
  return vi.fn(async (url: string) => {
    const href = String(url)
    if (href.includes("/hlsv2/probe")) return new Response("", { status: 500 })
    if (href.includes("/probe?url=")) {
      return Response.json({
        container: "matroska",
        duration: 60_000,
        streams: [
          { codec_type: "video", codec_name: "h264", stream: 0 },
          { codec_type: "audio", codec_name: "aac", stream: 1 },
          { codec_type: "subtitle", codec_name: "ass", stream: 2, lang: "eng" },
          { codec_type: "subtitle", codec_name: "subrip", stream: 3, lang: "eng" },
        ],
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

describe("embedded ASS and fonts", () => {
  it("lists and serves raw ASS and fonts on hlsv2 without calling the broken upstream routes", async () => {
    stubTools()
    const fetchMock = hlsv2Fetch()
    vi.stubGlobal("fetch", fetchMock)

    const result = await probeLaunch("launch-1", CAPS)
    expect(stremioHlsApi()).toBe("hlsv2")
    expect(result.subtitles).toEqual([
      expect.objectContaining({
        id: "2",
        format: "ass",
        url: "/api/stream/launch-1/hls/source/subtitle/2.ass",
      }),
      expect.objectContaining({
        id: "3",
        format: "srt",
        url: "/api/stream/launch-1/hls/subtitle3.m3u8",
      }),
    ])
    expect(result.fonts).toEqual([
      { name: "Anime.ttf", url: "/api/stream/launch-1/hls/source/attachment/4" },
    ])

    const ass = await proxyHls(new Request("http://127.0.0.1:3847/ass"), "launch-1", "source/subtitle/2.ass")
    expect(ass.status).toBe(200)
    expect(await ass.text()).toContain("Dialogue:")
    const font = await proxyHls(new Request("http://127.0.0.1:3847/font"), "launch-1", "source/attachment/4")
    expect(font.status).toBe(200)
    expect(Buffer.from(await font.arrayBuffer()).equals(FONT)).toBe(true)
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes("/source/subtitle/"))).toBe(false)
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes("/source/attachment/"))).toBe(false)
  })

  it("extracts legacy ASS as raw ASS and plain text as WebVTT", async () => {
    stubTools()
    const fetchMock = legacyFetch()
    vi.stubGlobal("fetch", fetchMock)

    const result = await probeLaunch("launch-1", CAPS)
    expect(stremioHlsApi()).toBe("legacy")
    expect(result.subtitles).toEqual([
      expect.objectContaining({
        id: "2",
        format: "ass",
        url: "/api/stream/launch-1/hls/source/subtitle/2.ass",
      }),
      expect.objectContaining({
        id: "3",
        format: "vtt",
        url: "/api/stream/launch-1/hls/subtitle3.vtt",
      }),
    ])
    expect(result.fonts[0]?.url).toBe("/api/stream/launch-1/hls/source/attachment/4")

    const vtt = await proxyHls(new Request("http://127.0.0.1:3847/vtt"), "launch-1", "subtitle3.vtt")
    expect(vtt.status).toBe(200)
    expect(await vtt.text()).toContain("WEBVTT")
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes("subs-eng"))).toBe(false)
  })

  it("omits empty or failed extracts and never lists those URLs", async () => {
    stubTools({
      extractAss: async () => "",
      extractVtt: async () => "WEBVTT\n",
      dumpFont: async () => Buffer.alloc(0),
    })
    vi.stubGlobal("fetch", legacyFetch())

    const result = await probeLaunch("launch-1", CAPS)
    expect(result.subtitles).toEqual([])
    expect(result.fonts).toEqual([])

    const ass = await proxyHls(new Request("http://127.0.0.1:3847/ass"), "launch-1", "source/subtitle/2.ass")
    expect(ass.status).toBe(404)
    expect((await ass.text()).length).toBeGreaterThan(0)
    const font = await proxyHls(new Request("http://127.0.0.1:3847/font"), "launch-1", "source/attachment/4")
    expect(font.status).toBe(404)
  })

  it("omits ASS and fonts when ffmpeg is missing, and keeps working hlsv2 text playlists", async () => {
    setEmbeddedMediaAvailable(false)
    vi.stubGlobal("fetch", hlsv2Fetch())
    const result = await probeLaunch("launch-1", CAPS)
    expect(result.subtitles).toEqual([
      expect.objectContaining({
        id: "3",
        format: "srt",
        url: "/api/stream/launch-1/hls/subtitle3.m3u8",
      }),
    ])
    expect(result.fonts).toEqual([])
  })

  it("lists both ASS tracks when hlsv2 ids are per-type and index is the file stream", async () => {
    const extractAss = vi.fn(async (_input: string, ordinal: number) => `${ASS}track ${ordinal}\n`)
    stubTools({
      probeStreams: async () => [
        { index: 0, codec_type: "video", codec_name: "hevc" },
        { index: 1, codec_type: "audio", codec_name: "aac" },
        { index: 2, codec_type: "audio", codec_name: "aac" },
        { index: 3, codec_type: "subtitle", codec_name: "ass" },
        { index: 4, codec_type: "subtitle", codec_name: "ass" },
        {
          index: 5,
          codec_type: "attachment",
          codec_name: "ttf",
          tags: { filename: "Font.ttf", mimetype: "application/x-truetype-font" },
        },
      ],
      extractAss,
    })
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const href = String(url)
        if (href.includes("/hlsv2/probe")) {
          return Response.json({
            format: { name: "matroska", duration: "1400" },
            streams: [
              { id: 0, index: 0, track: "video", codec: "hevc" },
              { id: 0, index: 1, track: "audio", codec: "aac", channels: 2, language: "jpn" },
              { id: 1, index: 2, track: "audio", codec: "aac", channels: 2, language: "eng" },
              {
                id: 0,
                index: 3,
                track: "subtitle",
                codec: "ass",
                title: "English [Signs-Songs]",
                language: "eng",
              },
              {
                id: 1,
                index: 4,
                track: "subtitle",
                codec: "ass",
                title: "English [Full]",
                language: "eng",
              },
              { id: 0, index: 5, track: "attachment", codec: "ttf" },
            ],
          })
        }
        if (href.includes("master.m3u8")) return new Response("#EXTM3U\n#EXT-X-ENDLIST\n")
        return new Response("no", { status: 404 })
      }),
    )

    const result = await probeLaunch("launch-1", CAPS)
    expect(result.subtitles).toEqual([
      expect.objectContaining({
        id: "0",
        format: "ass",
        title: "English [Signs-Songs]",
        url: "/api/stream/launch-1/hls/source/subtitle/0.ass",
      }),
      expect.objectContaining({
        id: "1",
        format: "ass",
        title: "English [Full]",
        url: "/api/stream/launch-1/hls/source/subtitle/1.ass",
      }),
    ])
    expect(extractAss).toHaveBeenCalledWith(PLAY, 0)
    expect(extractAss).toHaveBeenCalledWith(PLAY, 1)
    expect(result.fonts).toEqual([
      { name: "Font.ttf", url: "/api/stream/launch-1/hls/source/attachment/5" },
    ])

    const signs = await proxyHls(new Request("http://127.0.0.1:3847/ass"), "launch-1", "source/subtitle/0.ass")
    const full = await proxyHls(new Request("http://127.0.0.1:3847/ass"), "launch-1", "source/subtitle/1.ass")
    expect(signs.status).toBe(200)
    expect(full.status).toBe(200)
    expect(await signs.text()).toContain("track 0")
    expect(await full.text()).toContain("track 1")
  })

  it("extracts a real MKV with ffmpeg when the tools are installed", async () => {
    const ffmpeg = findMediaBinary("ffmpeg")
    const ffprobe = findMediaBinary("ffprobe")
    if (!ffmpeg || !ffprobe) return

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-embed-"))
    const fontSrc = "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"
    if (!fs.existsSync(fontSrc)) {
      fs.rmSync(dir, { recursive: true, force: true })
      return
    }
    const assPath = path.join(dir, "t.ass")
    const video = path.join(dir, "v.mp4")
    const mkv = path.join(dir, "ep.mkv")
    fs.writeFileSync(assPath, ASS)
    execFileSync(ffmpeg, ["-y", "-f", "lavfi", "-i", "color=c=black:s=160x120:d=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", video], {
      stdio: "ignore",
    })
    execFileSync(
      ffmpeg,
      [
        "-y",
        "-i",
        video,
        "-i",
        assPath,
        "-attach",
        fontSrc,
        "-metadata:s:t",
        "mimetype=application/x-truetype-font",
        "-c",
        "copy",
        "-c:s",
        "ass",
        mkv,
      ],
      { stdio: "ignore" },
    )

    resetBrowserPlayback()
    setPlaybackHolder("browser", "iphone")
    recordBrowserLaunch({ launchId: "launch-mkv", playUrl: mkv, local: true })
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const href = String(url)
        if (href.includes("/hlsv2/probe")) {
          return Response.json({
            format: { name: "matroska", duration: "1" },
            streams: [
              { id: 0, index: 0, track: "video", codec: "h264" },
              { id: 0, index: 1, track: "subtitle", codec: "ass", language: "eng" },
            ],
          })
        }
        if (href.includes("master.m3u8")) return new Response("#EXTM3U\n#EXT-X-ENDLIST\n")
        return new Response("no", { status: 404 })
      }),
    )

    const result = await probeLaunch("launch-mkv", CAPS)
    expect(result.subtitles).toEqual([
      expect.objectContaining({
        id: "0",
        format: "ass",
        url: "/api/stream/launch-mkv/hls/source/subtitle/0.ass",
      }),
    ])
    expect(result.fonts).toEqual([
      expect.objectContaining({ url: "/api/stream/launch-mkv/hls/source/attachment/2" }),
    ])
    const ass = await proxyHls(new Request("http://127.0.0.1:3847/ass"), "launch-mkv", "source/subtitle/0.ass")
    expect(ass.status).toBe(200)
    expect(await ass.text()).toContain("Hello")
    const font = await proxyHls(new Request("http://127.0.0.1:3847/font"), "launch-mkv", "source/attachment/2")
    expect(font.status).toBe(200)
    expect((await font.arrayBuffer()).byteLength).toBeGreaterThan(1000)
    fs.rmSync(dir, { recursive: true, force: true })
  })
})
