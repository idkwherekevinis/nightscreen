export type AddonStream = {
  name?: string
  title?: string
  description?: string
  url?: string
  infoHash?: string
  fileIdx?: number
  externalUrl?: string
  behaviorHints?: {
    filename?: string
    bingeGroup?: string
  }
}

import { logEvent } from "@/lib/log"
import { currentPrefs } from "@/lib/playback-prefs"
import { activeSourceUrls } from "@/lib/sources"
import type { MediaKind } from "@/lib/types"

/** Stremio's local streaming server, which turns torrents into HTTP streams. */
export const STREAM_SERVER =
  process.env.NIGHTSCREEN_STREAM_SERVER?.replace(/\/$/, "") ||
  "http://127.0.0.1:11470"
const SERVER = STREAM_SERVER

function isPlayableStream(stream: AddonStream): boolean {
  if (!stream.infoHash && !stream.url) return false
  // Direct links must be web URLs; anything else (file:, data:, options) is dropped.
  if (!stream.infoHash && stream.url && !/^https?:\/\//i.test(stream.url)) return false
  const blob = `${stream.name ?? ""} ${stream.title ?? ""} ${stream.description ?? ""}`.toLowerCase()
  if (blob.includes("configure") || blob.includes("reconfigure")) return false
  if (blob.includes("[❌]")) return false
  return true
}

function streamDedupeKey(stream: AddonStream): string {
  if (stream.infoHash) {
    return `ih:${stream.infoHash.toLowerCase()}:${stream.fileIdx ?? 0}`
  }
  return `url:${stream.url}`
}

async function fetchFromAddon(
  base: string,
  kind: MediaKind,
  imdbId: string,
  season: number,
  episode: number,
): Promise<AddonStream[]> {
  const id = kind === "movie" ? imdbId : `${imdbId}:${season}:${episode}`
  const url = `${base}/stream/${kind}/${encodeURIComponent(id)}.json`
  try {
    const res = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    })
    if (!res.ok) {
      logEvent("stream", "addon http error", { url, status: res.status })
      return []
    }
    const data = (await res.json()) as { streams?: AddonStream[] }
    const streams = (data.streams ?? []).filter(isPlayableStream)
    logEvent("stream", "addon result", { url, count: streams.length })
    return streams
  } catch (err) {
    logEvent("stream", "addon failed", {
      url,
      error: err instanceof Error ? err.message : String(err),
    })
    return []
  }
}

/**
 * Prefer a clean 1080p release over cams and giant packs. With the original
 * audio, favor subbed releases; with dub, favor English and dual audio.
 */
export function scoreStream(
  stream: AddonStream,
  audio: "original" | "dub" = "original",
): number {
  const blob = `${stream.name ?? ""} ${stream.title ?? ""} ${stream.behaviorHints?.filename ?? ""}`
  const text = blob.toLowerCase()
  let score = 0
  if (/\b2160p|\b4k\b/.test(text)) score += 25
  else if (/1080p/.test(text)) score += 80
  else if (/720p/.test(text)) score += 55
  else if (/480p/.test(text)) score += 15
  if (/\b(cam|hdcam|telesync|hdts|\bts\b)\b/.test(text)) score -= 500
  const subbed = /\b(subsplease|erai-raws|horriblesubs|judas|subs|softsub|eng-?subs|english sub)\b/.test(text)
  const dubbed = /\b(dub(bed)?|dual[ .-]?audio|multi[ .-]?audio|eng(lish)?[ .-]?dub)\b/.test(text)
  if (audio === "dub") {
    if (dubbed) score += 60
    else if (subbed) score -= 20
  } else {
    if (subbed) score += 45
    if (/\bdub(bed)?\b/.test(text) && !/sub/.test(text)) score -= 40
  }
  if (/complete series|001-\d{3}|seasons?\s*\d+\s*-\s*\d+/i.test(blob)) score -= 20
  const seeds = text.match(/👤\s*(\d+)/)
  if (seeds) score += Math.min(36, Math.round(Math.log10(Number(seeds[1]) + 1) * 16))
  return score
}

export function rankStreams(
  streams: AddonStream[],
  audio: "original" | "dub" = "original",
): AddonStream[] {
  return streams
    .map((stream, index) => ({ stream, index, score: scoreStream(stream, audio) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((row) => row.stream)
}

/** Query several addons in parallel; first playable wins ordering (addon order + their sort). */
export async function fetchSeriesStreams(
  imdbId: string,
  season: number,
  episode: number,
  kind: MediaKind = "series",
  bases?: string[],
  audio?: "original" | "dub",
): Promise<AddonStream[]> {
  audio ??= (await currentPrefs()).audioPreference
  bases ??= await activeSourceUrls()
  if (bases.length === 0) {
    logEvent("stream", "no sources enabled", { imdbId })
    return []
  }
  const batches = await Promise.all(
    bases.map((base) => fetchFromAddon(base, kind, imdbId, season, episode)),
  )

  const seen = new Set<string>()
  const merged: AddonStream[] = []
  for (const batch of batches) {
    for (const stream of batch) {
      const key = streamDedupeKey(stream)
      if (seen.has(key)) continue
      seen.add(key)
      merged.push(stream)
    }
  }
  const ranked = rankStreams(merged, audio)
  logEvent("stream", "ranked", {
    imdbId,
    kind,
    season,
    episode,
    count: ranked.length,
    top: ranked.slice(0, 5).map((stream) => ({
      score: scoreStream(stream, audio),
      label: streamLabel(stream),
    })),
  })
  return ranked
}

/** First stream in the merged list = "top". */
export function pickTopStream(streams: AddonStream[]): AddonStream | null {
  return streams[0] ?? null
}

export async function resolvePlayableUrl(stream: AddonStream): Promise<string> {
  if (stream.url && !stream.infoHash) return stream.url

  const infoHash = stream.infoHash?.toLowerCase()
  if (!infoHash) {
    if (stream.url) return stream.url
    throw new Error("Top stream has neither url nor infoHash")
  }

  const fileIdx = stream.fileIdx ?? 0

  const createRes = await fetch(`${SERVER}/${infoHash}/create`, {
    method: "GET",
    cache: "no-store",
    // A stuck create would otherwise leave TV mode waiting forever.
    signal: AbortSignal.timeout(45_000),
  })
  if (!createRes.ok) {
    const body = await createRes.text().catch(() => "")
    throw new Error(
      `Streaming server create failed (${createRes.status})${body ? `: ${body.slice(0, 120)}` : ""}`,
    )
  }

  return `${SERVER}/${infoHash}/${fileIdx}`
}

/** Try top N streams until one creates successfully. */
export async function resolveFirstPlayable(
  streams: AddonStream[],
  maxAttempts = 5,
): Promise<{ stream: AddonStream; playUrl: string } | null> {
  for (const stream of streams.slice(0, maxAttempts)) {
    try {
      const playUrl = await resolvePlayableUrl(stream)
      logEvent("stream", "playable", { label: streamLabel(stream), playUrl })
      return { stream, playUrl }
    } catch (err) {
      logEvent("stream", "create failed", {
        label: streamLabel(stream),
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }
  return null
}

export function streamLabel(stream: AddonStream): string {
  return (
    stream.title?.split("\n")[0]?.trim() ||
    stream.name ||
    stream.behaviorHints?.filename ||
    stream.infoHash ||
    "stream"
  )
}
