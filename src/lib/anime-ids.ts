import fs from "fs/promises"
import path from "path"
import { getSeriesMeta } from "@/lib/cinemeta"
import { logEvent } from "@/lib/log"
import { dataPath } from "@/lib/paths"

/**
 * IMDb → MyAnimeList / AniList / AniDB ids, from Kometa's Anime-IDs list
 * (https://github.com/Kometa-Team/Anime-IDs, MIT). The list is keyed by AniDB
 * id; each entry is one AniDB anime (usually one season or cour) with
 * tvdb_id, tvdb_season, tvdb_epoffset, mal_id, anilist_id and, for some,
 * imdb_id. Most TV entries carry no imdb_id, only tvdb_id, so a show is found
 * by its IMDb id directly where the list has it and otherwise through the TVDB
 * id that Cinemeta gives for it.
 *
 * tvdb_season -1 means the entry follows absolute numbering (One Piece and
 * other long runners); tvdb_epoffset is how many TVDB episodes of that season
 * come before the entry's own episode 1.
 */

export type AnimeIds = {
  malId?: number
  anilistId?: number
  anidbId?: number
  /** The episode number in the entry's own numbering (what AniSkip and MAL use). */
  episodeInEntry?: number
}

export type AnimeIdsHints = {
  /** TVDB id of the show, when the caller already knows it (saves a Cinemeta request). */
  tvdbId?: number
  /** Episode number counted across all regular seasons, for absolute-numbered entries. */
  absoluteEpisode?: number
}

export const ANIME_IDS_URL =
  "https://raw.githubusercontent.com/Kometa-Team/Anime-IDs/master/anime_ids.json"
const CACHE_VERSION = 1
const REFRESH_MS = 24 * 60 * 60_000
/** After a failed download, wait this long before trying again. */
const FAILURE_BACKOFF_MS = 60 * 60_000
const MAX_BYTES = 20 * 1024 * 1024
const DEFAULT_TIMEOUT_MS = 20_000
const MAX_SHOW_CACHE = 500

/** One AniDB entry: [anidb, mal, anilist, tvdb, tvdbSeason, epOffset, imdbIds]. */
type Row = [number, number | null, number | null, number | null, number | null, number, string[]]

type DiskCache = { v: number; fetchedAt: number; etag?: string; rows: Row[] }

type Index = {
  fetchedAt: number
  etag?: string
  rows: Row[]
  byImdb: Map<string, number[]>
  byTvdb: Map<number, number[]>
}

type ShowInfo = { tvdbId?: number; seasonCounts: Map<number, number> }

type State = {
  index: Index | null
  diskTried: boolean
  refreshing: Promise<Index | null> | null
  lastFailureAt: number
  shows: Map<string, ShowInfo | null>
  now: () => number
  timeoutMs: number
}

const globalForIds = globalThis as typeof globalThis & { __nightscreenAnimeIds?: State }

function freshState(): State {
  return {
    index: null,
    diskTried: false,
    refreshing: null,
    lastFailureAt: 0,
    shows: new Map(),
    now: Date.now,
    timeoutMs: DEFAULT_TIMEOUT_MS,
  }
}

function state(): State {
  if (!globalForIds.__nightscreenAnimeIds) globalForIds.__nightscreenAnimeIds = freshState()
  return globalForIds.__nightscreenAnimeIds
}

function cachePath(): string {
  return dataPath(path.join("cache", "anime-ids.json"))
}

/** A positive whole number, or the first of a comma-separated list ("849,4382"). */
function firstId(value: unknown): number | null {
  if (typeof value === "number") return Number.isInteger(value) && value > 0 ? value : null
  if (typeof value === "string") {
    const n = Number(value.split(",")[0].trim())
    return Number.isInteger(n) && n > 0 ? n : null
  }
  return null
}

function intOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) ? value : null
}

/** Rows from the downloaded list; null when it isn't the expected shape. */
export function rowsFromList(data: unknown): Row[] | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null
  const rows: Row[] = []
  for (const [key, raw] of Object.entries(data as Record<string, unknown>)) {
    const anidb = Number(key)
    if (!Number.isInteger(anidb) || anidb <= 0 || !raw || typeof raw !== "object") continue
    const e = raw as Record<string, unknown>
    const mal = firstId(e.mal_id)
    const anilist = firstId(e.anilist_id)
    if (mal == null && anilist == null) continue // nothing to look up with
    const imdbIds =
      typeof e.imdb_id === "string"
        ? e.imdb_id.split(",").map((s) => s.trim()).filter((s) => /^tt\d{5,10}$/.test(s))
        : []
    const offset = intOrNull(e.tvdb_epoffset)
    rows.push([
      anidb,
      mal,
      anilist,
      firstId(e.tvdb_id),
      intOrNull(e.tvdb_season),
      offset != null && offset >= 0 ? offset : 0,
      imdbIds,
    ])
  }
  return rows.length > 0 ? rows : null
}

function buildIndex(rows: Row[], fetchedAt: number, etag?: string): Index {
  const byImdb = new Map<string, number[]>()
  const byTvdb = new Map<number, number[]>()
  rows.forEach((row, i) => {
    for (const imdb of row[6]) {
      const list = byImdb.get(imdb)
      if (list) list.push(i)
      else byImdb.set(imdb, [i])
    }
    if (row[3] != null) {
      const list = byTvdb.get(row[3])
      if (list) list.push(i)
      else byTvdb.set(row[3], [i])
    }
  })
  return { fetchedAt, etag, rows, byImdb, byTvdb }
}

async function readDisk(): Promise<Index | null> {
  try {
    const cache = JSON.parse(await fs.readFile(cachePath(), "utf8")) as DiskCache
    if (cache?.v !== CACHE_VERSION || !Array.isArray(cache.rows) || !cache.rows.length) return null
    return buildIndex(cache.rows, Number(cache.fetchedAt) || 0, cache.etag)
  } catch {
    return null
  }
}

async function writeDisk(index: Index): Promise<void> {
  const file = cachePath()
  const body: DiskCache = { v: CACHE_VERSION, fetchedAt: index.fetchedAt, etag: index.etag, rows: index.rows }
  try {
    await fs.mkdir(path.dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    await fs.writeFile(tmp, JSON.stringify(body), "utf8")
    await fs.rename(tmp, file)
  } catch (err) {
    logEvent("anime-ids", "cache write failed", { error: String(err) })
  }
}

/** The body as text, or null when it is larger than `cap` bytes. */
async function readCapped(res: Response, cap: number): Promise<string | null> {
  const declared = Number(res.headers.get("content-length"))
  if (Number.isFinite(declared) && declared > cap) return null
  if (!res.body) {
    const text = await res.text()
    return Buffer.byteLength(text) > cap ? null : text
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > cap) {
      await reader.cancel().catch(() => {})
      return null
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString("utf8")
}

async function download(previous: Index | null): Promise<Index | null> {
  const s = state()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), s.timeoutMs)
  try {
    const headers: Record<string, string> = { accept: "application/json" }
    if (previous?.etag) headers["if-none-match"] = previous.etag
    const res = await fetch(ANIME_IDS_URL, { headers, signal: controller.signal, cache: "no-store" })
    if (res.status === 304 && previous) {
      const index = { ...previous, fetchedAt: s.now() }
      await writeDisk(index)
      return index
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const text = await readCapped(res, MAX_BYTES)
    if (text == null) throw new Error("list is larger than 20 MB")
    const rows = rowsFromList(JSON.parse(text))
    if (!rows) throw new Error("list has an unexpected shape")
    const index = buildIndex(rows, s.now(), res.headers.get("etag") ?? undefined)
    await writeDisk(index)
    logEvent("anime-ids", "list updated", { entries: rows.length })
    return index
  } catch (err) {
    s.lastFailureAt = s.now()
    logEvent("anime-ids", "list download failed", {
      error: controller.signal.aborted ? "timed out" : String(err),
    })
    return null
  } finally {
    clearTimeout(timer)
  }
}

function startRefresh(): Promise<Index | null> {
  const s = state()
  if (!s.refreshing) {
    s.refreshing = download(s.index)
      .then((index) => {
        if (index) s.index = index
        return s.index
      })
      .finally(() => {
        s.refreshing = null
      })
  }
  return s.refreshing
}

/**
 * The id list, downloaded at most once a day. A stale list is used while a
 * new one downloads in the background; with no list at all, this waits for it.
 */
async function getIndex(): Promise<Index | null> {
  const s = state()
  if (!s.index && !s.diskTried) {
    s.diskTried = true
    s.index = await readDisk()
  }
  const now = s.now()
  if (s.index && now - s.index.fetchedAt < REFRESH_MS) return s.index
  if (now - s.lastFailureAt < FAILURE_BACKOFF_MS) return s.index
  const pending = startRefresh()
  return s.index ?? (await pending)
}

/** TVDB id and episodes per season, from Cinemeta (cached per show). */
async function showInfo(imdbId: string): Promise<ShowInfo | null> {
  const s = state()
  if (s.shows.has(imdbId)) return s.shows.get(imdbId) ?? null
  let info: ShowInfo | null = null
  try {
    const meta = (await getSeriesMeta(imdbId)) as { tvdb_id?: unknown; videos?: Array<{ season?: number; episode?: number; number?: number }> }
    const seasonCounts = new Map<number, number>()
    const seen = new Set<string>()
    for (const v of meta.videos ?? []) {
      const ep = v.episode ?? v.number
      if (v.season == null || ep == null || seen.has(`${v.season}:${ep}`)) continue
      seen.add(`${v.season}:${ep}`)
      seasonCounts.set(v.season, (seasonCounts.get(v.season) ?? 0) + 1)
    }
    info = { tvdbId: firstId(meta.tvdb_id) ?? undefined, seasonCounts }
  } catch (err) {
    logEvent("anime-ids", "Cinemeta lookup failed", { imdbId, error: String(err) })
    return null // not cached: try again next time
  }
  if (s.shows.size >= MAX_SHOW_CACHE) s.shows.delete(s.shows.keys().next().value as string)
  s.shows.set(imdbId, info)
  return info
}

function toIds(row: Row, episodeInEntry?: number): AnimeIds {
  return {
    ...(row[1] != null ? { malId: row[1] } : {}),
    ...(row[2] != null ? { anilistId: row[2] } : {}),
    anidbId: row[0],
    ...(episodeInEntry != null ? { episodeInEntry } : {}),
  }
}

/** The entry whose episodes contain `episode`: the latest one starting before it. */
function pickByOffset(rows: Row[], episode: number): Row | null {
  // Latest start first; on a tie prefer an entry with a MAL id, then the lowest AniDB id.
  const rank = (r: Row) => [r[5], r[1] != null ? 1 : 0, -r[0]]
  let best: Row | null = null
  for (const row of rows) {
    if (row[5] >= episode) continue
    if (!best) {
      best = row
      continue
    }
    const [a, b] = [rank(row), rank(best)]
    const i = a.findIndex((v, k) => v !== b[k])
    if (i >= 0 && a[i] > b[i]) best = row
  }
  return best
}

function absoluteEpisode(info: ShowInfo | null, season: number, episode: number): number | undefined {
  if (season === 1) return episode
  if (!info || season < 1) return undefined
  let before = 0
  for (let s = 1; s < season; s++) {
    const count = info.seasonCounts.get(s)
    if (!count) return undefined // a gap would make the count wrong
    before += count
  }
  return before + episode
}

/** The entry for a Cinemeta season/episode among the show's AniDB entries. */
function match(rows: Row[], season: number, episode: number, absolute?: number): AnimeIds | null {
  if (season === 0) {
    // Specials: TVDB files many films and OVAs here at offset 0, so only a
    // lone special entry can be trusted.
    const specials = rows.filter((r) => r[4] === 0)
    return specials.length === 1 && specials[0][5] < episode
      ? toIds(specials[0], episode - specials[0][5])
      : null
  }
  const seasonal = pickByOffset(rows.filter((r) => r[4] === season), episode)
  if (seasonal) return toIds(seasonal, episode - seasonal[5])
  if (absolute != null) {
    const abs = pickByOffset(rows.filter((r) => r[4] === -1), absolute)
    if (abs) return toIds(abs, absolute - abs[5])
  }
  // A single entry that says nothing about seasons: take the episode as it is.
  if (rows.length === 1 && rows[0][4] == null) return toIds(rows[0], episode)
  return null
}

/**
 * MAL / AniList / AniDB ids for an IMDb id, and for a series episode the
 * episode's number within that entry. Never throws; null when unknown.
 */
export async function lookupAnimeIds(
  imdbId: string,
  season?: number,
  episode?: number,
  hints?: AnimeIdsHints,
): Promise<AnimeIds | null> {
  try {
    const id = imdbId.trim()
    if (!/^tt\d{5,10}$/.test(id)) return null
    const index = await getIndex()
    if (!index) return null
    const rowsAt = (list: number[] | undefined) => (list ?? []).map((i) => index.rows[i])
    const direct = rowsAt(index.byImdb.get(id))

    const isEpisode =
      season != null && episode != null && Number.isInteger(season) && Number.isInteger(episode) && episode > 0
    if (!isEpisode) {
      if (!direct.length) return null
      const row = [...direct].sort((a, b) => (a[1] == null ? 1 : 0) - (b[1] == null ? 1 : 0) || a[0] - b[0])[0]
      return toIds(row, episode != null && episode > 0 ? episode : undefined)
    }

    // Entries named by IMDb id, plus every entry of the same TVDB show.
    const byAnidb = new Map<number, Row>()
    const add = (rows: Row[]) => rows.forEach((r) => byAnidb.set(r[0], r))
    add(direct)
    for (const r of direct) if (r[3] != null) add(rowsAt(index.byTvdb.get(r[3])))

    let result = match([...byAnidb.values()], season, episode, hints?.absoluteEpisode ?? (season === 1 ? episode : undefined))
    if (result) return result

    // Ask Cinemeta for the show's TVDB id and season sizes.
    const needInfo = !hints?.tvdbId || (hints.absoluteEpisode == null && season > 1)
    const info = needInfo ? await showInfo(id) : null
    const tvdbId = hints?.tvdbId ?? info?.tvdbId
    if (tvdbId) add(rowsAt(index.byTvdb.get(tvdbId)))
    const absolute = hints?.absoluteEpisode ?? absoluteEpisode(info, season, episode)
    result = match([...byAnidb.values()], season, episode, absolute)
    return result
  } catch (err) {
    logEvent("anime-ids", "lookup failed", { imdbId, error: String(err) })
    return null
  }
}

/** For tests only. */
export const __animeIdsTesting = {
  reset(): void {
    globalForIds.__nightscreenAnimeIds = freshState()
  },
  setNow(now: () => number): void {
    state().now = now
  },
  setTimeoutMs(ms: number): void {
    state().timeoutMs = ms
  },
  /** The background download in progress, if any. */
  pending(): Promise<unknown> {
    return state().refreshing ?? Promise.resolve()
  },
  cachePath,
}
