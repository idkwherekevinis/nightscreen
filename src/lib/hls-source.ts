import { STREAM_SERVER } from "@/lib/streams"

/** Probe JSON the rest of browser playback already understands (ffprobe-shaped). */
export type HlsProbeBody = {
  format?: { name?: unknown; duration?: unknown }
  streams?: unknown
}

export type HlsSourceCaps = {
  formats: string[]
  videoCodecs: string[]
  audioCodecs: string[]
  maxAudioChannels: number
}

export type HlsSourceErrorCode = "probe_failed" | "hls_failed" | "stream_server_down"

export class HlsSourceError extends Error {
  code: HlsSourceErrorCode
  constructor(code: HlsSourceErrorCode, message: string) {
    super(message)
    this.code = code
  }
}

/**
 * Probe, convert, and fetch HLS for one launch. Routes talk to browser-playback,
 * which talks to this. A Nightscreen ffmpeg source can replace Stremio later
 * without changing those routes.
 *
 * Planned ffmpeg source (not built here): h264_vaapi when /dev/dri/renderD128
 * exists, otherwise libx264 veryfast; copy video when the browser can play it;
 * AAC stereo audio.
 */
export type BrowserHlsSource = {
  id: "stremio" | "ffmpeg"
  probe(mediaURL: string): Promise<HlsProbeBody>
  start(
    sessionId: string,
    mediaURL: string,
    caps: HlsSourceCaps,
    audioTrack?: string,
    startAtSec?: number,
  ): Promise<string>
  fetchFile(
    sessionId: string,
    file: string,
    mediaURL: string,
    caps: HlsSourceCaps,
    audioTrack: string | undefined,
    request: Request,
  ): Promise<Response>
  /** Session-relative HLS path for a playlist reference, or null to drop it. */
  pathFromPlaylistRef(raw: string, playlistPath: string): string | null
}

function hlsQuery(mediaURL: string, caps: HlsSourceCaps, audioTrack?: string): string {
  const q = new URLSearchParams()
  q.set("mediaURL", mediaURL)
  for (const codec of caps.videoCodecs) q.append("videoCodecs", codec)
  for (const codec of caps.audioCodecs) q.append("audioCodecs", codec)
  q.set("maxAudioChannels", String(caps.maxAudioChannels))
  if (audioTrack && /^\d+$/.test(audioTrack)) q.set("audioStream", audioTrack)
  return q.toString()
}

function passRange(request: Request, headers: Headers) {
  const range = request.headers.get("range")
  if (range) headers.set("Range", range)
  const ifRange = request.headers.get("if-range")
  if (ifRange) headers.set("If-Range", ifRange)
}

const stremioHlsSource: BrowserHlsSource = {
  id: "stremio",

  async probe(mediaURL) {
    let res: Response
    try {
      res = await fetch(`${STREAM_SERVER}/hlsv2/probe?mediaURL=${encodeURIComponent(mediaURL)}`, {
        cache: "no-store",
        signal: AbortSignal.timeout(20_000),
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      throw new HlsSourceError("stream_server_down", `Stremio's streaming server did not answer the probe (${message})`)
    }
    if (!res.ok) {
      const body = await res.text().catch(() => "")
      throw new HlsSourceError("probe_failed", `Probe failed (${res.status})${body ? `: ${body.slice(0, 160)}` : ""}`)
    }
    try {
      return (await res.json()) as HlsProbeBody
    } catch {
      throw new HlsSourceError("probe_failed", "Probe returned a body that isn't JSON")
    }
  },

  async start(sessionId, mediaURL, caps, audioTrack, startAtSec) {
    // Stremio hlsv2 has no start/offset query. Seek is the client's job
    // (hls.js startPosition / video.currentTime) using probe.startAtSec.
    void startAtSec
    let res: Response
    try {
      res = await fetch(`${STREAM_SERVER}/hlsv2/${sessionId}/master.m3u8?${hlsQuery(mediaURL, caps, audioTrack)}`, {
        cache: "no-store",
        signal: AbortSignal.timeout(30_000),
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      throw new HlsSourceError("hls_failed", `HLS start failed (${message})`)
    }
    if (!res.ok) {
      const body = await res.text().catch(() => "")
      throw new HlsSourceError("hls_failed", `HLS start failed (${res.status})${body ? `: ${body.slice(0, 160)}` : ""}`)
    }
    const text = await res.text()
    if (!text.includes("#EXTM3U")) throw new HlsSourceError("hls_failed", "HLS start did not return a playlist")
    return text
  },

  async fetchFile(sessionId, file, mediaURL, caps, audioTrack, request) {
    const upstreamUrl = `${STREAM_SERVER}/hlsv2/${sessionId}/${file}?${hlsQuery(mediaURL, caps, audioTrack)}`
    const headers = new Headers()
    passRange(request, headers)
    try {
      return await fetch(upstreamUrl, { headers, cache: "no-store" })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      throw new HlsSourceError("hls_failed", `HLS fetch failed (${message})`)
    }
  },

  pathFromPlaylistRef(raw, playlistPath) {
    const trimmed = raw.trim()
    if (!trimmed) return null
    const baseDir = playlistPath.includes("/") ? playlistPath.slice(0, playlistPath.lastIndexOf("/") + 1) : ""
    const server = STREAM_SERVER.replace(/\/$/, "")
    let pathPart = trimmed
    try {
      if (/^https?:\/\//i.test(trimmed)) {
        const url = new URL(trimmed)
        const allowed = new URL(server)
        if (url.origin !== allowed.origin) return null
        pathPart = url.pathname + url.search
        const marker = "/hlsv2/"
        const at = pathPart.indexOf(marker)
        if (at < 0) return null
        const rest = pathPart.slice(at + marker.length)
        const slash = rest.indexOf("/")
        if (slash < 0) return null
        pathPart = rest.slice(slash + 1)
      } else if (trimmed.startsWith("/")) {
        const marker = "/hlsv2/"
        const at = trimmed.indexOf(marker)
        if (at >= 0) {
          const rest = trimmed.slice(at + marker.length)
          const slash = rest.indexOf("/")
          pathPart = slash < 0 ? rest : rest.slice(slash + 1)
        } else {
          return null
        }
      } else {
        pathPart = baseDir + trimmed
      }
    } catch {
      return null
    }
    const q = pathPart.indexOf("?")
    return q >= 0 ? pathPart.slice(0, q) : pathPart
  },
}

const globalForHls = globalThis as typeof globalThis & { __nightscreenHlsSource?: BrowserHlsSource }

export function browserHlsSource(): BrowserHlsSource {
  return globalForHls.__nightscreenHlsSource ?? stremioHlsSource
}

/** Swap the HLS backend. Routes stay the same. Pass null to restore Stremio. */
export function setBrowserHlsSource(source: BrowserHlsSource | null): void {
  if (source) globalForHls.__nightscreenHlsSource = source
  else delete globalForHls.__nightscreenHlsSource
}
