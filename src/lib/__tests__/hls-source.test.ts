import { afterEach, describe, expect, it, vi } from "vitest"
import {
  probeLaunch,
  recordBrowserLaunch,
  resetBrowserPlayback,
  setPlaybackHolder,
} from "@/lib/browser-playback"
import { browserHlsSource, setBrowserHlsSource, type BrowserHlsSource } from "@/lib/hls-source"

vi.mock("@/lib/log", () => ({ logEvent: () => undefined }))

afterEach(() => {
  setBrowserHlsSource(null)
  resetBrowserPlayback()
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
    const result = await probeLaunch("launch-1", {
      formats: ["mp4"],
      videoCodecs: ["h264"],
      audioCodecs: ["aac"],
      maxAudioChannels: 2,
    })
    expect(result.mode).toBe("hls")
    expect(result.url).toBe("/api/stream/launch-1/hls/master.m3u8")
    expect(result.readyRanges).toBeNull()
  })
})
