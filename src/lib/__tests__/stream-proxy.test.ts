import fs from "fs"
import os from "os"
import path from "path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  allowedHlsPath,
  proxyDirect,
  recordBrowserLaunch,
  resetBrowserPlayback,
  rewritePlaylist,
  serveLocalFile,
  setPlaybackHolder,
} from "@/lib/browser-playback"

vi.mock("@/lib/log", () => ({ logEvent: () => undefined }))

const HASH = "a".repeat(40)
const PLAY = `http://127.0.0.1:11470/${HASH}/0`

beforeEach(() => {
  resetBrowserPlayback()
  setPlaybackHolder("browser", "iphone")
  recordBrowserLaunch({ launchId: "launch-1", playUrl: PLAY })
})

afterEach(() => {
  resetBrowserPlayback()
  vi.unstubAllGlobals()
})

describe("direct proxy Range passthrough", () => {
  it("forwards Range and returns the upstream 206", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      expect(headers.get("Range")).toBe("bytes=100-199")
      return new Response("partial-bytes", {
        status: 206,
        headers: {
          "Content-Range": "bytes 100-199/1000",
          "Accept-Ranges": "bytes",
          "Content-Type": "video/mp4",
          "Content-Length": "13",
        },
      })
    })
    vi.stubGlobal("fetch", fetchMock)
    const res = await proxyDirect(
      new Request("http://127.0.0.1:3847/api/stream/launch-1/direct", {
        headers: { Range: "bytes=100-199" },
      }),
      "launch-1",
    )
    expect(res.status).toBe(206)
    expect(res.headers.get("Content-Range")).toBe("bytes 100-199/1000")
    expect(await res.text()).toBe("partial-bytes")
    expect(fetchMock).toHaveBeenCalledWith(PLAY, expect.anything())
  })
})

describe("playlist rewriting", () => {
  it("keeps media lines and URI attributes on this origin", () => {
    const body = [
      "#EXTM3U",
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Japanese",URI="audio0.m3u8"',
      "#EXT-X-STREAM-INF:BANDWIDTH=1000,AUDIO=\"aud\"",
      "video0.m3u8",
      "http://127.0.0.1:11470/hlsv2/abcd/audio0.m3u8?mediaURL=http://evil.example/x",
    ].join("\n")
    const out = rewritePlaylist(body, "launch-1", "master.m3u8")
    expect(out).toContain('URI="/api/stream/launch-1/hls/audio0.m3u8"')
    expect(out).toContain("/api/stream/launch-1/hls/video0.m3u8")
    expect(out).toContain("/api/stream/launch-1/hls/audio0.m3u8")
    expect(out).not.toContain("11470")
    expect(out).not.toContain("evil.example")
  })

  it("does not rewrite a foreign absolute URL into a proxy target", () => {
    const out = rewritePlaylist("#EXTM3U\nhttps://evil.example/seg.ts\n", "launch-1", "video0.m3u8")
    expect(out).not.toContain("https://evil.example/seg.ts")
    expect(out).not.toContain("/api/stream/launch-1/hls/https")
  })
})

describe("no open proxy", () => {
  it("refuses a launch that isn't current or recent", async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)
    const res = await proxyDirect(new Request("http://127.0.0.1:3847/x"), "other-launch")
    expect(res.status).toBe(404)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("refuses HLS paths that walk out of the session", () => {
    expect(allowedHlsPath("../secret")).toBe(false)
    expect(allowedHlsPath("master.m3u8/../../etc/passwd")).toBe(false)
    expect(allowedHlsPath("source/subtitle/0.ass")).toBe(true)
    expect(allowedHlsPath("subtitle3.m3u8")).toBe(true)
    expect(allowedHlsPath("subtitle3.vtt")).toBe(true)
    expect(allowedHlsPath("subs-eng.m3u8")).toBe(false)
    expect(allowedHlsPath("video0/segment1.m4s")).toBe(true)
    expect(allowedHlsPath("stream-q-720/100.ts")).toBe(true)
    expect(allowedHlsPath("stream-1.m3u8")).toBe(true)
  })
})

describe("local file path guard", () => {
  let dir: string
  let file: string

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-stream-"))
    file = path.join(dir, "ep.mp4")
    fs.writeFileSync(file, "0123456789abcdef")
    recordBrowserLaunch({ launchId: "launch-local", playUrl: file, local: true })
  })

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it("serves a Range of the prepared file", async () => {
    const res = await serveLocalFile(
      new Request("http://127.0.0.1:3847/file", { headers: { Range: "bytes=2-5" } }),
      "launch-local",
    )
    expect(res.status).toBe(206)
    expect(res.headers.get("Content-Range")).toBe("bytes 2-5/16")
    expect(await res.text()).toBe("2345")
  })

  it("does not read a different path the client might name", async () => {
    const res = await serveLocalFile(new Request("http://127.0.0.1:3847/file"), "launch-1")
    expect(res.status).toBe(400)
  })

  it("refuses a launch id that isn't the prepared file", async () => {
    const res = await serveLocalFile(new Request("http://127.0.0.1:3847/file"), "nope")
    expect(res.status).toBe(404)
  })
})
