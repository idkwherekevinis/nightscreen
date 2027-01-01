import { execFile as execFileCb } from "child_process"
import fs from "fs"
import os from "os"
import path from "path"
import { promisify } from "util"
import { findMediaBinary } from "@/lib/platform"

const execFile = promisify(execFileCb)

const FONT_EXT = /\.(?:otc|otf|ttc|ttf)$/i
const FONT_MIME = new Set([
  "application/font-sfnt",
  "application/vnd.ms-opentype",
  "application/x-font-opentype",
  "application/x-font-ttf",
  "application/x-truetype-font",
  "font/collection",
  "font/otf",
  "font/sfnt",
  "font/ttf",
])

export type MediaStream = {
  index: number
  codec_type?: string
  codec_name?: string
  tags?: { filename?: string; mimetype?: string }
}

export type EmbeddedMediaTools = {
  probeStreams(input: string): Promise<MediaStream[]>
  extractAss(input: string, ordinal: number): Promise<string>
  extractVtt(input: string, ordinal: number): Promise<string>
  dumpFont(input: string, streamIndex: number): Promise<Buffer>
}

export type PreparedSubtitle = {
  /** Public id from the Stremio probe. On hlsv2 this is per track type, not the file index. */
  id: string
  format: "ass" | "srt" | "vtt" | "text"
  /** Global ffprobe stream index, when the probe provides it. */
  index?: number
  /** Position among every subtitle stream, including image tracks that are not listed. */
  ordinal: number
}

export type PreparedFont = {
  id: string
  name?: string
  mime: string
}

type LaunchCache = {
  ass: Map<string, string>
  vtt: Map<string, string>
  fonts: Map<string, { name?: string; mime: string; bytes: Buffer }>
  streams?: MediaStream[]
}

const globalForMedia = globalThis as typeof globalThis & {
  __nightscreenEmbeddedCache?: Map<string, LaunchCache>
  __nightscreenEmbeddedTools?: EmbeddedMediaTools | null
  __nightscreenEmbeddedAvailable?: boolean | null
}

function caches(): Map<string, LaunchCache> {
  return (globalForMedia.__nightscreenEmbeddedCache ??= new Map())
}

function launchCache(launchId: string): LaunchCache {
  const all = caches()
  let row = all.get(launchId)
  if (!row) {
    row = { ass: new Map(), vtt: new Map(), fonts: new Map() }
    all.set(launchId, row)
  }
  return row
}

export function resetEmbeddedMedia(): void {
  globalForMedia.__nightscreenEmbeddedCache = undefined
  delete globalForMedia.__nightscreenEmbeddedTools
  delete globalForMedia.__nightscreenEmbeddedAvailable
}

/** Test seam. Pass null to restore ffmpeg. */
export function setEmbeddedMediaTools(tools: EmbeddedMediaTools | null): void {
  if (tools) globalForMedia.__nightscreenEmbeddedTools = tools
  else delete globalForMedia.__nightscreenEmbeddedTools
}

/** Test seam. `false` pretends ffmpeg/ffprobe are missing. */
export function setEmbeddedMediaAvailable(available: boolean | null): void {
  if (available === null) delete globalForMedia.__nightscreenEmbeddedAvailable
  else globalForMedia.__nightscreenEmbeddedAvailable = available
}

export function embeddedToolsReady(): boolean {
  if (globalForMedia.__nightscreenEmbeddedTools) return true
  if (globalForMedia.__nightscreenEmbeddedAvailable === false) return false
  if (globalForMedia.__nightscreenEmbeddedAvailable === true) return true
  return Boolean(findMediaBinary("ffmpeg") && findMediaBinary("ffprobe"))
}

function tools(): EmbeddedMediaTools {
  return globalForMedia.__nightscreenEmbeddedTools ?? realTools
}

function isFontStream(stream: MediaStream): boolean {
  if (stream.codec_type !== "attachment") return false
  const name = stream.tags?.filename ?? ""
  const mime = (stream.tags?.mimetype ?? "").split(";")[0]!.trim().toLowerCase()
  const codec = (stream.codec_name ?? "").toLowerCase()
  return FONT_EXT.test(name) || FONT_MIME.has(mime) || codec === "ttf" || codec === "otf" || codec === "ttc"
}

function fontMime(stream: MediaStream): string {
  const mime = (stream.tags?.mimetype ?? "").split(";")[0]!.trim().toLowerCase()
  if (mime) return mime
  const name = stream.tags?.filename ?? ""
  if (/\.otf$/i.test(name) || stream.codec_name === "otf") return "font/otf"
  if (/\.ttc$/i.test(name) || stream.codec_name === "ttc") return "font/collection"
  return "font/ttf"
}

function subtitleOrdinal(streams: MediaStream[], streamIndex: number): number | null {
  let ordinal = 0
  for (const stream of streams) {
    if (stream.codec_type !== "subtitle") continue
    if (stream.index === streamIndex) return ordinal
    ordinal += 1
  }
  return null
}

function looksLikeAss(text: string): boolean {
  return /\[Script Info\]/i.test(text) || /^Dialogue:/m.test(text)
}

function looksLikeVtt(text: string): boolean {
  const body = text.replace(/^\uFEFF/, "").trim()
  return body.startsWith("WEBVTT") && /-->/.test(body)
}

async function streamsFor(launchId: string, input: string): Promise<MediaStream[] | null> {
  const cache = launchCache(launchId)
  if (cache.streams) return cache.streams
  try {
    const streams = await tools().probeStreams(input)
    cache.streams = streams
    return streams
  } catch {
    return null
  }
}

async function cachedAss(launchId: string, trackId: string, input: string, ordinal: number): Promise<string | null> {
  const cache = launchCache(launchId)
  const hit = cache.ass.get(trackId)
  if (hit) return hit
  try {
    const text = (await tools().extractAss(input, ordinal)).trim()
    if (!text || !looksLikeAss(text)) return null
    cache.ass.set(trackId, text)
    return text
  } catch {
    return null
  }
}

async function cachedVtt(launchId: string, trackId: string, input: string, ordinal: number): Promise<string | null> {
  const cache = launchCache(launchId)
  const hit = cache.vtt.get(trackId)
  if (hit) return hit
  try {
    const text = (await tools().extractVtt(input, ordinal)).trim()
    if (!text || !looksLikeVtt(text)) return null
    cache.vtt.set(trackId, text)
    return text
  } catch {
    return null
  }
}

async function cachedFont(
  launchId: string,
  fontId: string,
  input: string,
  stream: MediaStream,
): Promise<{ name?: string; mime: string; bytes: Buffer } | null> {
  const cache = launchCache(launchId)
  const hit = cache.fonts.get(fontId)
  if (hit) return hit
  try {
    const bytes = await tools().dumpFont(input, stream.index)
    if (!bytes.length) return null
    const row = {
      ...(stream.tags?.filename ? { name: stream.tags.filename } : {}),
      mime: fontMime(stream),
      bytes,
    }
    cache.fonts.set(fontId, row)
    return row
  } catch {
    return null
  }
}

/**
 * Keep only subtitle and font URLs that can be served with a non-empty body.
 * ASS is extracted on every Stremio API. Plain text becomes WebVTT only on legacy.
 * hlsv2 plain-text tracks keep their working VTT playlist and are not extracted.
 */
export async function prepareEmbeddedMedia(
  launchId: string,
  input: string,
  subtitles: PreparedSubtitle[],
  legacy: boolean,
): Promise<{ keepSubtitleIds: Set<string>; fonts: PreparedFont[] }> {
  const keepSubtitleIds = new Set<string>()
  const fonts: PreparedFont[] = []
  const needsTools = subtitles.some((sub) => sub.format === "ass" || legacy) || embeddedToolsReady()
  const keepHlsv2Text = () => {
    for (const sub of subtitles) {
      if (sub.format !== "ass" && !legacy) keepSubtitleIds.add(sub.id)
    }
  }
  if (!needsTools || !embeddedToolsReady()) {
    keepHlsv2Text()
    return { keepSubtitleIds, fonts }
  }

  const streams = await streamsFor(launchId, input)
  if (!streams) {
    keepHlsv2Text()
    return { keepSubtitleIds, fonts }
  }

  for (const sub of subtitles) {
    if (sub.format !== "ass" && !legacy) {
      keepSubtitleIds.add(sub.id)
      continue
    }
    const ordinal =
      sub.index !== undefined ? (subtitleOrdinal(streams, sub.index) ?? sub.ordinal) : sub.ordinal
    if (!Number.isInteger(ordinal) || ordinal < 0) continue
    const text =
      sub.format === "ass"
        ? await cachedAss(launchId, sub.id, input, ordinal)
        : await cachedVtt(launchId, sub.id, input, ordinal)
    if (text) keepSubtitleIds.add(sub.id)
  }

  for (const stream of streams) {
    if (!isFontStream(stream)) continue
    const id = String(stream.index)
    const font = await cachedFont(launchId, id, input, stream)
    if (!font) continue
    fonts.push({ id, ...(font.name ? { name: font.name } : {}), mime: font.mime })
  }
  return { keepSubtitleIds, fonts }
}

export function cachedAssText(launchId: string, trackId: string): string | undefined {
  return caches().get(launchId)?.ass.get(trackId)
}

export function cachedVttText(launchId: string, trackId: string): string | undefined {
  return caches().get(launchId)?.vtt.get(trackId)
}

export function cachedFontBytes(
  launchId: string,
  fontId: string,
): { name?: string; mime: string; bytes: Buffer } | undefined {
  return caches().get(launchId)?.fonts.get(fontId)
}

async function run(bin: string, args: string[], timeout: number): Promise<string> {
  const { stdout } = await execFile(bin, args, { timeout, maxBuffer: 32 * 1024 * 1024 })
  return typeof stdout === "string" ? stdout : String(stdout)
}

const realTools: EmbeddedMediaTools = {
  async probeStreams(input) {
    const ffprobe = findMediaBinary("ffprobe")
    if (!ffprobe) throw new Error("ffprobe missing")
    const stdout = await run(
      ffprobe,
      ["-v", "error", "-print_format", "json", "-show_streams", input],
      20_000,
    )
    const body = JSON.parse(stdout) as { streams?: MediaStream[] }
    return Array.isArray(body.streams) ? body.streams : []
  },

  async extractAss(input, ordinal) {
    const ffmpeg = findMediaBinary("ffmpeg")
    if (!ffmpeg) throw new Error("ffmpeg missing")
    return run(
      ffmpeg,
      ["-nostdin", "-i", input, "-map", `0:s:${ordinal}`, "-c:s", "copy", "-f", "ass", "pipe:1"],
      45_000,
    )
  },

  async extractVtt(input, ordinal) {
    const ffmpeg = findMediaBinary("ffmpeg")
    if (!ffmpeg) throw new Error("ffmpeg missing")
    return run(ffmpeg, ["-nostdin", "-i", input, "-map", `0:s:${ordinal}`, "-f", "webvtt", "pipe:1"], 45_000)
  },

  async dumpFont(input, streamIndex) {
    const ffmpeg = findMediaBinary("ffmpeg")
    if (!ffmpeg) throw new Error("ffmpeg missing")
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-font-"))
    const out = path.join(dir, "font.bin")
    try {
      try {
        await execFile(
          ffmpeg,
          ["-nostdin", "-y", `-dump_attachment:${streamIndex}`, out, "-i", input, "-t", "0", "-f", "null", "-"],
          { timeout: 20_000 },
        )
      } catch (err) {
        if (!fs.existsSync(out) || fs.statSync(out).size === 0) throw err
      }
      return fs.readFileSync(out)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  },
}
