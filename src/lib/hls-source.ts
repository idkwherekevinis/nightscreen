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
  /** hlsv2 restarts conversion to change audio. Legacy remux exposes renditions. */
  audioChange?: "restart" | "renditions"
}

type StremioApi = "hlsv2" | "legacy"

const LEGACY_QUALITIES = [320, 480, 720]
const LEGACY_TAIL =
  /(?:^|\/)((?:master|hls)\.m3u8|stream(?:-q-(?:o|\d+)|-\d+)(?:\.m3u8|\/\d+\.ts)|subs-[A-Za-z0-9_-]{1,16}\.m3u8)$/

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

function serverOrigin(): string {
  return STREAM_SERVER.replace(/\/$/, "")
}

/** Torrent play URLs are `/{infoHash}/{idx}`. Anything else uses the legacy `url` form. */
export function legacyHlsBase(mediaURL: string): string {
  const server = serverOrigin()
  if (mediaURL.startsWith(`${server}/`)) {
    const rest = mediaURL.slice(server.length + 1)
    const torrent = /^([a-fA-F0-9]{40})\/(\d+)(?:\/|$|\?)/.exec(rest)
    if (torrent) return `${server}/${torrent[1]!.toLowerCase()}/${torrent[2]}`
  }
  return `${server}/url/${encodeURIComponent(mediaURL)}`
}

export function legacyHlsUrl(mediaURL: string, file: string): string {
  return `${legacyHlsBase(mediaURL)}/${file}`
}

function stripQuery(path: string): string {
  const q = path.indexOf("?")
  return q >= 0 ? path.slice(0, q) : path
}

function hlsv2PathFromRef(raw: string, playlistPath: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const baseDir = playlistPath.includes("/") ? playlistPath.slice(0, playlistPath.lastIndexOf("/") + 1) : ""
  const server = serverOrigin()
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
  return stripQuery(pathPart)
}

function legacyPathFromRef(raw: string, playlistPath: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const baseDir = playlistPath.includes("/") ? playlistPath.slice(0, playlistPath.lastIndexOf("/") + 1) : ""
  let pathPart = trimmed
  try {
    if (/^https?:\/\//i.test(trimmed)) {
      const url = new URL(trimmed)
      if (url.origin !== new URL(serverOrigin()).origin) return null
      pathPart = url.pathname
    } else if (trimmed.startsWith("/")) {
      pathPart = trimmed
    } else {
      pathPart = baseDir + trimmed
    }
  } catch {
    return null
  }
  const clean = stripQuery(pathPart)
  const tail = LEGACY_TAIL.exec(clean)
  return tail ? tail[1]! : null
}

type LegacyProbeStream = {
  codec_type?: unknown
  codec_name?: unknown
  stream?: unknown
  default?: unknown
  lang?: unknown
  size?: unknown
  channels?: unknown
}

/** Legacy `/probe` uses ffmpeg field names and duration in milliseconds. */
export function normalizeLegacyProbe(raw: unknown): HlsProbeBody {
  const body = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {}
  const durationMs = typeof body.duration === "number" ? body.duration : Number(body.duration)
  const streamsIn = Array.isArray(body.streams) ? body.streams : []
  const streams = streamsIn.flatMap((item, index) => {
    if (!item || typeof item !== "object") return []
    const stream = item as LegacyProbeStream
    const track = typeof stream.codec_type === "string" ? stream.codec_type : ""
    const codec = typeof stream.codec_name === "string" ? stream.codec_name : ""
    if (!track) return []
    const id = typeof stream.stream === "number" ? stream.stream : index
    return [
      {
        id,
        index: id,
        track,
        codec,
        ...(typeof stream.lang === "string" && stream.lang && stream.lang !== "und" ? { language: stream.lang } : {}),
        ...(stream.default === true || stream.default === 1 ? { default: true } : {}),
        ...(typeof stream.channels === "number" ? { channels: stream.channels } : {}),
        ...(Array.isArray(stream.size) ? { size: stream.size } : {}),
      },
    ]
  })
  return {
    format: {
      ...(typeof body.container === "string" ? { name: body.container } : {}),
      ...(Number.isFinite(durationMs) && durationMs > 0 ? { duration: durationMs / 1000 } : {}),
    },
    streams,
  }
}

function videoNeedsTranscode(probe: HlsProbeBody | undefined, caps: HlsSourceCaps): boolean {
  const streams = Array.isArray(probe?.streams) ? (probe!.streams as { track?: unknown; codec?: unknown }[]) : []
  const video = streams.find((stream) => stream.track === "video")
  const codec = typeof video?.codec === "string" ? video.codec.toLowerCase() : ""
  if (!codec) return true
  return !caps.videoCodecs.some((allowed) => codec.includes(allowed.toLowerCase()))
}

function legacyQuality(probe: HlsProbeBody | undefined): number {
  const streams = Array.isArray(probe?.streams) ? (probe!.streams as { track?: unknown; size?: unknown }[]) : []
  const video = streams.find((stream) => stream.track === "video")
  const height = Array.isArray(video?.size) && typeof video.size[1] === "number" ? video.size[1] : 720
  const fit = LEGACY_QUALITIES.filter((quality) => quality <= height)
  return fit.length ? fit[fit.length - 1]! : LEGACY_QUALITIES[0]!
}

function transcodeMaster(quality: number): string {
  return ["#EXTM3U", "#EXT-X-VERSION:4", `#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=2500000`, `stream-q-${quality}.m3u8`, ""].join(
    "\n",
  )
}

const globalForApi = globalThis as typeof globalThis & {
  __nightscreenStremioApi?: StremioApi
  __nightscreenLegacyProbe?: { mediaURL: string; body: HlsProbeBody }
  __nightscreenLegacyTranscode?: boolean
}

export function resetStremioHlsDetection(): void {
  delete globalForApi.__nightscreenStremioApi
  delete globalForApi.__nightscreenLegacyProbe
  delete globalForApi.__nightscreenLegacyTranscode
}

export function stremioHlsApi(): StremioApi | undefined {
  return globalForApi.__nightscreenStremioApi
}

async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json()
  } catch {
    return null
  }
}

function looksLikeHlsv2Probe(body: unknown): body is HlsProbeBody {
  if (!body || typeof body !== "object") return false
  const row = body as HlsProbeBody
  return !!row.format || Array.isArray(row.streams)
}

async function detectAndProbe(mediaURL: string): Promise<HlsProbeBody> {
  const cached = globalForApi.__nightscreenStremioApi
  if (cached === "legacy") return probeLegacy(mediaURL)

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

  const text = await res.text().catch(() => "")
  let parsed: unknown = null
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    parsed = null
  }

  if (res.ok && looksLikeHlsv2Probe(parsed)) {
    globalForApi.__nightscreenStremioApi = "hlsv2"
    return parsed
  }

  // Peak's Stremio 4.19 server has no /hlsv2 routes: empty 500, or 404.
  const missing = res.status === 404 || (res.status === 500 && !text.trim())
  if (!cached && missing) {
    globalForApi.__nightscreenStremioApi = "legacy"
    return probeLegacy(mediaURL)
  }

  if (cached === "hlsv2" || res.ok) {
    throw new HlsSourceError("probe_failed", `Probe failed (${res.status})${text ? `: ${text.slice(0, 160)}` : ""}`)
  }
  throw new HlsSourceError("probe_failed", `Probe failed (${res.status})${text ? `: ${text.slice(0, 160)}` : ""}`)
}

async function probeLegacy(mediaURL: string): Promise<HlsProbeBody> {
  let res: Response
  try {
    res = await fetch(`${STREAM_SERVER}/probe?url=${encodeURIComponent(mediaURL)}`, {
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
  const raw = await readJson(res)
  if (!raw || typeof raw !== "object") throw new HlsSourceError("probe_failed", "Probe returned a body that isn't JSON")
  const body = normalizeLegacyProbe(raw)
  globalForApi.__nightscreenLegacyProbe = { mediaURL, body }
  return body
}

async function fetchPlaylist(url: string): Promise<string> {
  let res: Response
  try {
    res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(30_000) })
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
}

const stremioHlsSource: BrowserHlsSource = {
  id: "stremio",

  get audioChange() {
    if (globalForApi.__nightscreenStremioApi === "legacy" && !globalForApi.__nightscreenLegacyTranscode) return "renditions"
    return "restart"
  },

  probe: detectAndProbe,

  async start(sessionId, mediaURL, caps, audioTrack, startAtSec) {
    // Neither Stremio API takes a start offset. The browser seeks to startAtSec.
    void startAtSec
    if (globalForApi.__nightscreenStremioApi === "legacy") {
      const cached = globalForApi.__nightscreenLegacyProbe
      const probe = cached?.mediaURL === mediaURL ? cached.body : await probeLegacy(mediaURL)
      if (videoNeedsTranscode(probe, caps)) {
        globalForApi.__nightscreenLegacyTranscode = true
        return transcodeMaster(legacyQuality(probe))
      }
      globalForApi.__nightscreenLegacyTranscode = false
      return fetchPlaylist(legacyHlsUrl(mediaURL, "master.m3u8"))
    }
    return fetchPlaylist(`${STREAM_SERVER}/hlsv2/${sessionId}/master.m3u8?${hlsQuery(mediaURL, caps, audioTrack)}`)
  },

  async fetchFile(sessionId, file, mediaURL, caps, audioTrack, request) {
    if (globalForApi.__nightscreenStremioApi === "legacy" && file === "master.m3u8") {
      const cached = globalForApi.__nightscreenLegacyProbe
      const probe = cached?.mediaURL === mediaURL ? cached.body : await probeLegacy(mediaURL)
      if (videoNeedsTranscode(probe, caps)) {
        globalForApi.__nightscreenLegacyTranscode = true
        return new Response(transcodeMaster(legacyQuality(probe)), {
          status: 200,
          headers: { "Content-Type": "application/vnd.apple.mpegurl" },
        })
      }
    }
    const upstreamUrl =
      globalForApi.__nightscreenStremioApi === "legacy"
        ? legacyHlsUrl(mediaURL, file)
        : `${STREAM_SERVER}/hlsv2/${sessionId}/${file}?${hlsQuery(mediaURL, caps, audioTrack)}`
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
    if (globalForApi.__nightscreenStremioApi === "legacy") return legacyPathFromRef(raw, playlistPath)
    return hlsv2PathFromRef(raw, playlistPath)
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
