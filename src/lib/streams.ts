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

import path from "path"
import { lookupAnimeIds } from "@/lib/anime-ids"
import { episodesFromMeta, getSeriesMeta } from "@/lib/cinemeta"
import {
  assignScan,
  filesForEpisode,
  getFolderScan,
  isPlayableLocalFile,
  localEpisodeKeys,
  type EpisodeRef,
  type MatchedFile,
} from "@/lib/local-library"
import { logEvent } from "@/lib/log"
import { currentPrefs } from "@/lib/playback-prefs"
import {
  activeFolderPaths,
  activeSourceUrls,
  fetchAddonJson,
  isFolderSource,
  redactAddonUrl,
  sourcesFor,
  trustedAddonUrls,
} from "@/lib/sources"
import { readStore } from "@/lib/store"
import { isDead, noteCreateOk, noteCreateTimeout, noteEngine, serverLooksBusy } from "@/lib/stream-engines"
import type { AllowlistedShow, AppStore, MediaKind } from "@/lib/types"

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
 * Prefer a clean 1080p release over cams and giant packs. With dub, favor
 * English and dual audio. For anime with the original audio, favor subbed
 * releases (fansub group tags mean nothing on other titles).
 */
export function scoreStream(
  stream: AddonStream,
  audio: "original" | "dub" = "original",
  anime = false,
): number {
  const blob = `${stream.name ?? ""} ${stream.title ?? ""} ${stream.behaviorHints?.filename ?? ""}`
  const text = blob.toLowerCase()
  let score = 0
  if (/\b2160p|\b4k\b/.test(text)) score += 25
  else if (/1080p/.test(text)) score += 80
  else if (/720p/.test(text)) score += 55
  else if (/480p/.test(text)) score += 15
  if (/\b(cam|hdcam|telesync|hdts|\bts\b)\b/.test(text)) score -= 500
  const subbed = anime && /\b(subsplease|erai-raws|horriblesubs|judas|subs|softsub|eng-?subs|english sub)\b/.test(text)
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
  anime = false,
): AddonStream[] {
  return streams
    .map((stream, index) => ({ stream, index, score: scoreStream(stream, audio, anime) }))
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
  const anime = await isAnime(imdbId)
  const ranked = rankStreams(merged, audio, anime)
  logEvent("stream", "ranked", {
    imdbId,
    kind,
    season,
    episode,
    count: ranked.length,
    top: ranked.slice(0, 5).map((stream) => ({
      score: scoreStream(stream, audio, anime),
      label: streamLabel(stream),
    })),
  })
  return ranked
}

async function isAnime(imdbId: string): Promise<boolean> {
  return (await lookupAnimeIds(imdbId)) !== null
}

/** First stream in the merged list = "top". */
export function pickTopStream(streams: AddonStream[]): AddonStream | null {
  return streams[0] ?? null
}

/**
 * How long Stremio's streaming server gets to open a torrent. It answers once
 * it has the torrent's metadata, which a torrent with peers usually has in
 * seconds, but a server that has been busy for hours can take much longer.
 */
export const CREATE_TIMEOUT_MS = 45_000

export async function resolvePlayableUrl(stream: AddonStream): Promise<string> {
  if (stream.url && !stream.infoHash) return stream.url

  const infoHash = stream.infoHash?.toLowerCase()
  if (!infoHash) {
    if (stream.url) return stream.url
    throw new Error("Top stream has neither url nor infoHash")
  }

  const fileIdx = stream.fileIdx ?? 0

  let createRes: Response
  try {
    createRes = await fetch(`${SERVER}/${infoHash}/create`, {
      method: "GET",
      cache: "no-store",
      // A stuck create would otherwise leave TV mode waiting forever.
      signal: AbortSignal.timeout(CREATE_TIMEOUT_MS),
    })
  } catch (err) {
    if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
      // No metadata in time: no peers, or a busy server. A second timeout
      // keeps the torrent out of picks; several in a row point at the server.
      // The server keeps working on it, so it is tracked like any other and
      // removed once it is old.
      noteCreateTimeout(infoHash)
      void noteEngine(SERVER, infoHash)
    }
    throw err
  }
  noteCreateOk(infoHash)
  if (!createRes.ok) {
    const body = await createRes.text().catch(() => "")
    throw new Error(
      `Streaming server create failed (${createRes.status})${body ? `: ${body.slice(0, 120)}` : ""}`,
    )
  }

  // Keep the streaming server's memory in check: only the newest few torrents stay loaded.
  void noteEngine(SERVER, infoHash)
  return `${SERVER}/${infoHash}/${fileIdx}`
}

/** Stop trying more streams for one episode after this long, so TV mode moves on. */
export const RESOLVE_BUDGET_MS = 100_000

/** Try top N streams until one creates successfully. */
export async function resolveFirstPlayable(
  streams: AddonStream[],
  maxAttempts = 5,
  budgetMs = RESOLVE_BUDGET_MS,
): Promise<{ stream: AddonStream; playUrl: string } | null> {
  // A torrent that stalled before (often a pack holding every episode) stays out.
  const live = streams.filter((s) => !isDead(s.infoHash))
  if (live.length < streams.length) {
    logEvent("stream", "passed over torrents that stalled before", { count: streams.length - live.length })
  }
  const started = Date.now()
  for (const stream of live.slice(0, maxAttempts)) {
    if (Date.now() - started >= budgetMs) {
      logEvent("stream", "gave up on this episode's streams", { afterMs: Date.now() - started })
      break
    }
    // Every create is timing out: trying more torrents only adds to the load.
    if (serverLooksBusy()) {
      logEvent("stream", "streaming server looks busy; not trying more streams")
      break
    }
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

// ---- Your own files -----------------------------------------------------------------
//
// Folder sources are asked before any addon: a local file starts at once,
// costs nothing and needs neither addons nor Stremio's streaming server.

/** Longest a pick waits for a folder scan that is running (a stale list is used after). */
const LOCAL_SCAN_WAIT_MS = 5000
const EPISODE_LIST_TTL_MS = 6 * 60 * 60_000

type EpisodeListCache = Map<string, { at: number; episodes: EpisodeRef[] }>
const globalForStreams = globalThis as typeof globalThis & { __nightscreenEpisodeLists?: EpisodeListCache }

/**
 * The show's regular episodes in Cinemeta numbering, to place absolute
 * numbers ("Show - 75") in their season. Only asked when a file needs it.
 */
async function cinemetaEpisodes(imdbId: string): Promise<EpisodeRef[] | null> {
  const cache = (globalForStreams.__nightscreenEpisodeLists ??= new Map())
  const hit = cache.get(imdbId)
  if (hit && Date.now() - hit.at < EPISODE_LIST_TTL_MS) return hit.episodes
  try {
    const episodes = episodesFromMeta(await getSeriesMeta(imdbId), { skipSpecials: true }).map(
      ({ season, episode }) => ({ season, episode }),
    )
    cache.set(imdbId, { at: Date.now(), episodes })
    return episodes
  } catch (err) {
    logEvent("stream", "episode list failed", {
      imdbId,
      error: err instanceof Error ? err.message : String(err),
    })
    return null
  }
}

export type LocalStream = {
  /** Absolute path of the file, for mpv. */
  path: string
  label: string
  /** The folder source it came from. */
  folder: string
}

async function matchedIn(
  folder: string,
  show: AllowlistedShow,
  shows: AllowlistedShow[],
  waitMs = LOCAL_SCAN_WAIT_MS,
): Promise<MatchedFile[]> {
  const scan = await getFolderScan(folder, { waitMs })
  if (!scan) return []
  return assignScan(scan, shows).get(show.id) ?? []
}

/** Best file first: the same quality and audio preferences as addon streams, then the bigger file. */
function rankLocal(hits: MatchedFile[], audio: "original" | "dub", anime: boolean): MatchedFile[] {
  return hits
    .map((hit, index) => {
      const filename = path.basename(hit.file.path)
      const score = scoreStream({ title: filename, behaviorHints: { filename } }, audio, anime)
      return { hit, index, score }
    })
    .sort((a, b) => b.score - a.score || b.hit.file.size - a.hit.file.size || a.index - b.index)
    .map((row) => row.hit)
}

/**
 * A file of your own for this episode (or film), from the folder sources
 * that are turned on, in list order. Null when there is none, the show isn't
 * on the shelf, or no folder is set up.
 */
export async function findLocalStream(
  imdbId: string,
  season: number,
  episode: number,
  kind: MediaKind = "series",
  opts: { audio?: "original" | "dub" } = {},
): Promise<LocalStream | null> {
  const folders = await activeFolderPaths()
  if (folders.length === 0) return null
  const shows = (await readStore()).shows ?? []
  const found = shows.find((s) => s.imdbId === imdbId)
  if (!found) return null
  const show: AllowlistedShow = { ...found, kind: found.kind ?? kind }
  const audio = opts.audio ?? (await currentPrefs()).audioPreference
  for (const folder of folders) {
    const matched = await matchedIn(folder, show, shows)
    if (matched.length === 0) continue
    const hits = (
      await filesForEpisode(show, matched, season, episode, () => cinemetaEpisodes(imdbId))
    ).filter((hit) => isPlayableLocalFile(hit.file.path))
    if (hits.length === 0) continue
    const best = rankLocal(hits, audio, await isAnime(imdbId))[0]!
    const label = path.basename(best.file.path)
    logEvent("stream", "local file", { imdbId, season, episode, file: best.file.path })
    return { path: best.file.path, label, folder }
  }
  logEvent("stream", "no local file", { imdbId, season, episode, folders: folders.length })
  return null
}

/** A show's files across the folder sources that are on: how many, and which episodes. */
export async function localEpisodesFor(
  show: AllowlistedShow,
  opts: { store?: AppStore; waitMs?: number; episodes?: EpisodeRef[] } = {},
): Promise<{ files: number; episodes: Set<string> }> {
  const store = opts.store ?? (await readStore())
  const folders = sourcesFor(store)
    .sources.filter(isFolderSource)
    .filter((s) => s.enabled)
    .map((s) => s.path)
  const shows = store.shows ?? []
  let files = 0
  const episodes = new Set<string>()
  for (const folder of folders) {
    const matched = await matchedIn(folder, show, shows, opts.waitMs ?? LOCAL_SCAN_WAIT_MS)
    files += matched.length
    let list = opts.episodes
    if (!list && show.kind !== "movie" && matched.some((m) => m.parsed.number !== undefined)) {
      list = (await cinemetaEpisodes(show.imdbId)) ?? undefined
    }
    for (const key of localEpisodeKeys(show, matched, list)) episodes.add(key)
  }
  return { files, episodes }
}

/**
 * The episodes worth picking for a show, given your folders: with no addon
 * turned on only local episodes can play, and the localOnly policy asks for
 * the same whenever the show has local files. Otherwise unchanged.
 */
export async function limitToLocalEpisodes<T extends EpisodeRef>(
  show: AllowlistedShow,
  episodes: T[],
): Promise<T[]> {
  const store = await readStore()
  const hasFolders = sourcesFor(store).sources.some((s) => isFolderSource(s) && s.enabled)
  if (!hasFolders) return episodes
  const addonsOn = (await activeSourceUrls()).length > 0
  const localOnly = !!store.policy?.localOnly
  if (addonsOn && !localOnly) return episodes
  const { episodes: keys } = await localEpisodesFor(show, { store })
  if (keys.size === 0) return addonsOn ? episodes : []
  return episodes.filter((e) => keys.has(`${e.season}:${e.episode}`))
}
