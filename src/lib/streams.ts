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
import {
  activeSourceUrls,
  fetchAddonJson,
  redactAddonUrl,
  trustedAddonUrls,
} from "@/lib/sources"
import type { MediaKind } from "@/lib/types"

/** Stremio's local streaming server, which turns torrents into HTTP streams. */
export const STREAM_SERVER =
  process.env.NIGHTSCREEN_STREAM_SERVER?.replace(/\/$/, "") ||
  "http://127.0.0.1:11470"
const SERVER = STREAM_SERVER

const INFO_HASH = /^[a-f0-9]{40}$/i
const MAX_FILE_IDX = 9999

function optionalText(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined
}

/**
 * Keep only fields of the shape Nightscreen expects. An addon is someone
 * else's server: the infoHash goes into a streaming-server URL and the url
 * goes to mpv, so anything odd there drops the stream instead of passing on.
 */
export function sanitizeStream(raw: unknown): AddonStream | null {
  if (!raw || typeof raw !== "object") return null
  const row = raw as Record<string, unknown>
  const out: AddonStream = {}

  if (row.infoHash !== undefined && row.infoHash !== null) {
    if (typeof row.infoHash !== "string" || !INFO_HASH.test(row.infoHash)) return null
    out.infoHash = row.infoHash
  }
  if (row.fileIdx !== undefined && row.fileIdx !== null) {
    const idx = row.fileIdx
    if (typeof idx !== "number" || !Number.isInteger(idx) || idx < 0 || idx > MAX_FILE_IDX) {
      return null
    }
    out.fileIdx = idx
  }
  if (row.url !== undefined && row.url !== null) {
    // Direct links must be web URLs; anything else (file:, data:, options) is dropped.
    const ok = typeof row.url === "string" && /^https?:\/\/[^\s]+$/i.test(row.url)
    if (ok) out.url = row.url as string
    else if (!out.infoHash) return null
  }
  if (!out.infoHash && !out.url) return null

  for (const key of ["name", "title", "description", "externalUrl"] as const) {
    const text = optionalText(row[key])
    if (text !== undefined) out[key] = text
  }
  const hints = row.behaviorHints
  if (hints && typeof hints === "object") {
    const h = hints as Record<string, unknown>
    const filename = optionalText(h.filename)
    const bingeGroup = optionalText(h.bingeGroup)
    if (filename !== undefined || bingeGroup !== undefined) {
      out.behaviorHints = {
        ...(filename !== undefined ? { filename } : {}),
        ...(bingeGroup !== undefined ? { bingeGroup } : {}),
      }
    }
  }
  return out
}

function isPlayableStream(stream: AddonStream): boolean {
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
  trusted: boolean,
): Promise<AddonStream[]> {
  const id = kind === "movie" ? imdbId : `${imdbId}:${season}:${episode}`
  const url = `${base}/stream/${kind}/${encodeURIComponent(id)}.json`
  // The URL can hold a debrid key, so the log only ever sees it redacted.
  const shown = redactAddonUrl(url)
  try {
    const data = (await fetchAddonJson(url, { timeoutMs: 12_000, trusted })) as {
      streams?: unknown
    } | null
    const list = Array.isArray(data?.streams) ? data.streams : []
    const streams = list
      .map(sanitizeStream)
      .filter((s): s is AddonStream => s !== null && isPlayableStream(s))
    logEvent("stream", "addon result", { url: shown, count: streams.length })
    return streams
  } catch (err) {
    logEvent("stream", "addon failed", {
      url: shown,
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
  const trusted = trustedAddonUrls()
  const batches = await Promise.all(
    bases.map((base) => fetchFromAddon(base, kind, imdbId, season, episode, trusted.has(base))),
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
      logEvent("stream", "playable", { label: streamLabel(stream), playUrl: redactAddonUrl(playUrl) })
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
