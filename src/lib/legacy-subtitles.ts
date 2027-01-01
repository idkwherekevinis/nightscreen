import { execFile as execFileCb } from "child_process"
import { promisify } from "util"
import { findExecutable } from "@/lib/platform"

const execFile = promisify(execFileCb)

export type LegacySubtitleExtractor = (input: string, ordinal: number) => Promise<string>

const globalForSubs = globalThis as typeof globalThis & {
  __nightscreenLegacySubCache?: Map<string, string>
  __nightscreenLegacySubExtractor?: LegacySubtitleExtractor | null
  __nightscreenFfmpegPath?: string | null
  __nightscreenFfmpegOverride?: string | null
}

function cache(): Map<string, string> {
  return (globalForSubs.__nightscreenLegacySubCache ??= new Map())
}

export function resetLegacySubtitles(): void {
  globalForSubs.__nightscreenLegacySubCache = undefined
  delete globalForSubs.__nightscreenLegacySubExtractor
  delete globalForSubs.__nightscreenFfmpegPath
  delete globalForSubs.__nightscreenFfmpegOverride
}

/** Test seam. Pass null to restore ffmpeg. */
export function setLegacySubtitleExtractor(extractor: LegacySubtitleExtractor | null): void {
  if (extractor) globalForSubs.__nightscreenLegacySubExtractor = extractor
  else delete globalForSubs.__nightscreenLegacySubExtractor
  delete globalForSubs.__nightscreenFfmpegPath
}

/** Test seam. `null` pretends ffmpeg is missing. `undefined` restores detection. */
export function setLegacyFfmpegPathForTest(ffmpegPath: string | null | undefined): void {
  if (ffmpegPath === undefined) delete globalForSubs.__nightscreenFfmpegOverride
  else globalForSubs.__nightscreenFfmpegOverride = ffmpegPath
  delete globalForSubs.__nightscreenFfmpegPath
}

export function legacyFfmpegPath(): string | null {
  if (globalForSubs.__nightscreenLegacySubExtractor) return "test"
  if (globalForSubs.__nightscreenFfmpegOverride !== undefined) return globalForSubs.__nightscreenFfmpegOverride
  if (globalForSubs.__nightscreenFfmpegPath !== undefined) return globalForSubs.__nightscreenFfmpegPath
  const found = findExecutable("ffmpeg")
  globalForSubs.__nightscreenFfmpegPath = found
  return found
}

function cacheKey(launchId: string, trackId: string): string {
  return `${launchId}:${trackId}`
}

export function cachedLegacySubtitle(launchId: string, trackId: string): string | undefined {
  return cache().get(cacheKey(launchId, trackId))
}

async function extractWithFfmpeg(input: string, ordinal: number): Promise<string> {
  const ffmpeg = legacyFfmpegPath()
  if (!ffmpeg || ffmpeg === "test") return ""
  const { stdout } = await execFile(
    ffmpeg,
    ["-nostdin", "-i", input, "-map", `0:s:${ordinal}`, "-f", "webvtt", "pipe:1"],
    { timeout: 45_000, maxBuffer: 16 * 1024 * 1024 },
  )
  return typeof stdout === "string" ? stdout : String(stdout)
}

/** Extract one embedded text track to WebVTT. Empty output is treated as failure. */
export async function extractLegacySubtitle(
  launchId: string,
  trackId: string,
  input: string,
  ordinal: number,
): Promise<string | null> {
  const hit = cachedLegacySubtitle(launchId, trackId)
  if (hit) return hit
  const extractor = globalForSubs.__nightscreenLegacySubExtractor ?? extractWithFfmpeg
  if (!globalForSubs.__nightscreenLegacySubExtractor && !legacyFfmpegPath()) return null
  try {
    const text = (await extractor(input, ordinal)).trim()
    if (!text) return null
    cache().set(cacheKey(launchId, trackId), text)
    return text
  } catch {
    return null
  }
}
