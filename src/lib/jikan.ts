import fs from "fs"
import path from "path"
import { lookupAnimeIds, type AnimeIdsHints } from "@/lib/anime-ids"
import { logEvent } from "@/lib/log"
import { dataPath } from "@/lib/paths"

/**
 * Filler and recap flags per episode from Jikan, the unofficial MyAnimeList
 * API (https://api.jikan.moe/v4), keyed by MAL id and the episode's number in
 * that MAL entry (see lookupAnimeIds in anime-ids.ts).
 *
 * Jikan allows 3 requests a second and 60 a minute, so every request goes
 * through one shared queue, and answers are cached on disk for days: a week
 * for shows still airing, 60 days for finished ones.
 */

export type EpisodeFlags = { filler: boolean; recap: boolean }
export type SkipOptions = {
  filler: boolean
  recap: boolean
  /** skippableEpisodes only: return what is known after this long (default 4 s). */
  budgetMs?: number
}
export type EpisodeRef = { season: number; episode: number; absoluteEpisode?: number }

export const JIKAN_API = "https://api.jikan.moe/v4"
const CACHE_VERSION = 1
const DEFAULT_TIMEOUT_MS = 10_000
const AIRING_TTL_MS = 7 * 24 * 60 * 60_000
const FINISHED_TTL_MS = 60 * 24 * 60 * 60_000
/** After a failed refresh, wait this long before trying again. */
const FAILURE_BACKOFF_MS = 60 * 60_000
/** 100 episodes a page; 40 pages covers One Piece several times over. */
const MAX_PAGES = 40
const DEFAULT_BUDGET_MS = 4_000
const LOOKUP_CONCURRENCY = 8
/** Jikan's limits, with a little slack for clock differences. */
const PER_SECOND = 3
const SECOND_WINDOW_MS = 1_100
const PER_MINUTE = 60
const MINUTE_WINDOW_MS = 61_000
const DEFAULT_RETRY_AFTER_MS = 2_000
const MAX_RETRY_AFTER_MS = 30_000
const MEMORY_MAX = 200

/** [episode, filler 0/1, recap 0/1] */
type FlagRow = [number, 0 | 1, 0 | 1]

type DiskCache = {
  v: number
  malId: number
  /** Last complete fetch; 0 when none has succeeded yet. */
  fetchedAt: number
  /** Last failed refresh, 0 if none since the last success. */
  failedAt: number
  /** true: airing or not yet aired (short refresh); false: finished; null: unknown. */
  airing: boolean | null
  episodes: FlagRow[]
}

type Entry = {
  fetchedAt: number
  failedAt: number
  airing: boolean | null
  flags: Map<number, EpisodeFlags>
}

type State = {
  memory: Map<number, Entry>
  inflight: Map<number, Promise<Map<number, EpisodeFlags>>>
  /** Start times granted by the rate limiter, oldest first. */
  slots: number[]
  now: () => number
  timeoutMs: number
}

const globalForJikan = globalThis as typeof globalThis & { __nightscreenJikan?: State }

function freshState(): State {
  return { memory: new Map(), inflight: new Map(), slots: [], now: () => Date.now(), timeoutMs: DEFAULT_TIMEOUT_MS }
}

function state(): State {
  if (!globalForJikan.__nightscreenJikan) globalForJikan.__nightscreenJikan = freshState()
  return globalForJikan.__nightscreenJikan
}

function cachePath(malId: number): string {
  return dataPath(path.join("cache", "jikan", `${malId}.json`))
}

function sleep(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve()
}

// ---------------------------------------------------------------- rate limit

/**
 * Waits for a request slot: at most PER_SECOND starts in any SECOND_WINDOW_MS
 * and PER_MINUTE in any MINUTE_WINDOW_MS, across every caller. Slots are
 * reserved synchronously, so callers start in the order they asked.
 */
async function takeSlot(): Promise<void> {
  const s = state()
  const now = s.now()
  let ready = now
  const { slots } = s
  if (slots.length >= PER_SECOND) ready = Math.max(ready, slots[slots.length - PER_SECOND] + SECOND_WINDOW_MS)
  if (slots.length >= PER_MINUTE) ready = Math.max(ready, slots[slots.length - PER_MINUTE] + MINUTE_WINDOW_MS)
  slots.push(ready)
  if (slots.length > PER_MINUTE) slots.splice(0, slots.length - PER_MINUTE)
  await sleep(ready - now)
}

// ------------------------------------------------------------------- network

type Fetched = { kind: "ok"; body: unknown } | { kind: "notfound" } | { kind: "error"; error: string }

function retryAfterMs(res: Response, now: number): number {
  const header = res.headers.get("retry-after")
  if (header) {
    const secs = Number(header)
    if (Number.isFinite(secs) && secs >= 0) return Math.min(secs * 1000, MAX_RETRY_AFTER_MS)
    const at = Date.parse(header)
    if (Number.isFinite(at)) return Math.min(Math.max(at - now, 0), MAX_RETRY_AFTER_MS)
  }
  return DEFAULT_RETRY_AFTER_MS
}

async function requestOnce(url: string): Promise<Fetched | { kind: "limited"; waitMs: number }> {
  await takeSlot()
  const s = state()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), s.timeoutMs)
  try {
    const res = await fetch(url, { signal: controller.signal, headers: { accept: "application/json" }, cache: "no-store" })
    if (res.status === 429) {
      await res.body?.cancel().catch(() => {})
      return { kind: "limited", waitMs: retryAfterMs(res, s.now()) }
    }
    if (res.status === 404) {
      await res.body?.cancel().catch(() => {})
      return { kind: "notfound" }
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {})
      return { kind: "error", error: `HTTP ${res.status}` }
    }
    return { kind: "ok", body: await res.json() }
  } catch (err) {
    return { kind: "error", error: controller.signal.aborted ? "timed out" : String(err) }
  } finally {
    clearTimeout(timer)
  }
}

/** GET a Jikan path, retrying once after a 429. */
async function getJson(pathAndQuery: string): Promise<Fetched> {
  const url = `${JIKAN_API}${pathAndQuery}`
  let result = await requestOnce(url)
  if (result.kind === "limited") {
    await sleep(result.waitMs)
    result = await requestOnce(url)
    if (result.kind === "limited") return { kind: "error", error: "HTTP 429" }
  }
  return result
}

// --------------------------------------------------------------------- parse

/** Flags from one /anime/{id}/episodes page, and whether another page follows. */
export function parseEpisodesPage(body: unknown): { rows: FlagRow[]; hasNext: boolean } | null {
  const b = body as { data?: unknown; pagination?: { has_next_page?: unknown } } | null
  if (!b || typeof b !== "object" || !Array.isArray(b.data)) return null
  const rows: FlagRow[] = []
  for (const item of b.data as Array<Record<string, unknown> | null>) {
    const ep = item?.mal_id
    if (typeof ep !== "number" || !Number.isInteger(ep) || ep <= 0) continue
    rows.push([ep, item?.filler === true ? 1 : 0, item?.recap === true ? 1 : 0])
  }
  return { rows, hasNext: b.pagination?.has_next_page === true }
}

/** true for airing or not-yet-aired, false for finished, null when unclear. */
export function parseAiring(body: unknown): boolean | null {
  const data = (body as { data?: { airing?: unknown; status?: unknown } } | null)?.data
  if (!data || typeof data !== "object") return null
  if (data.airing === true || data.status === "Currently Airing" || data.status === "Not yet aired") return true
  if (data.status === "Finished Airing") return false
  if (data.airing === false) return false
  return null
}

// --------------------------------------------------------------------- cache

function toMap(rows: FlagRow[]): Map<number, EpisodeFlags> {
  const map = new Map<number, EpisodeFlags>()
  for (const [ep, f, r] of rows) map.set(ep, { filler: f === 1, recap: r === 1 })
  return map
}

function toRows(map: Map<number, EpisodeFlags>): FlagRow[] {
  return [...map].sort((a, b) => a[0] - b[0]).map(([ep, x]) => [ep, x.filler ? 1 : 0, x.recap ? 1 : 0])
}

function blankEntry(): Entry {
  return { fetchedAt: 0, failedAt: 0, airing: null, flags: new Map() }
}

function readDisk(malId: number): Entry | null {
  try {
    const cache = JSON.parse(fs.readFileSync(cachePath(malId), "utf8")) as DiskCache
    if (cache?.v !== CACHE_VERSION || cache.malId !== malId || !Array.isArray(cache.episodes)) return null
    const rows = cache.episodes.filter(
      (r): r is FlagRow => Array.isArray(r) && Number.isInteger(r[0]) && r[0] > 0,
    )
    return {
      fetchedAt: Number(cache.fetchedAt) || 0,
      failedAt: Number(cache.failedAt) || 0,
      airing: typeof cache.airing === "boolean" ? cache.airing : null,
      flags: toMap(rows),
    }
  } catch {
    return null
  }
}

function writeDisk(malId: number, entry: Entry): void {
  const file = cachePath(malId)
  const body: DiskCache = {
    v: CACHE_VERSION,
    malId,
    fetchedAt: entry.fetchedAt,
    failedAt: entry.failedAt,
    airing: entry.airing,
    episodes: toRows(entry.flags),
  }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(body), "utf8")
    fs.renameSync(tmp, file)
  } catch (err) {
    logEvent("jikan", "cache write failed", { malId, error: String(err) })
  }
}

function entryFor(malId: number): Entry {
  const { memory } = state()
  let entry = memory.get(malId)
  if (entry) {
    memory.delete(malId) // most recently used goes last
  } else {
    entry = readDisk(malId) ?? blankEntry()
  }
  memory.set(malId, entry)
  while (memory.size > MEMORY_MAX) memory.delete(memory.keys().next().value as number)
  return entry
}

function ttlOf(entry: Entry): number {
  return entry.airing === false ? FINISHED_TTL_MS : AIRING_TTL_MS
}

// ------------------------------------------------------------------- refresh

async function refresh(malId: number, entry: Entry): Promise<Map<number, EpisodeFlags>> {
  const s = state()
  const fresh = new Map<number, EpisodeFlags>()
  let failure: string | null = null
  let complete = false
  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await getJson(`/anime/${malId}/episodes?page=${page}`)
    if (res.kind === "notfound") {
      complete = page === 1 // no such anime: nothing to flag
      if (!complete) failure = "HTTP 404 on a later page"
      break
    }
    if (res.kind === "error") {
      failure = res.error
      break
    }
    const parsed = parseEpisodesPage(res.body)
    if (!parsed) {
      failure = "unexpected response"
      break
    }
    for (const [ep, f, r] of parsed.rows) fresh.set(ep, { filler: f === 1, recap: r === 1 })
    if (!parsed.hasNext || page === MAX_PAGES) {
      complete = true
      break
    }
  }

  if (!complete) {
    // Keep what we had, with any newer pages on top, and wait before retrying.
    for (const [ep, x] of fresh) entry.flags.set(ep, x)
    entry.failedAt = s.now()
    logEvent("jikan", "episode flags unavailable", { malId, error: failure })
    writeDisk(malId, entry)
    return entry.flags
  }

  // Whether the show still airs decides when to look again; failing that, keep the old answer.
  const info = await getJson(`/anime/${malId}`)
  const airing = info.kind === "ok" ? parseAiring(info.body) : null

  entry.flags = fresh
  entry.fetchedAt = s.now()
  entry.failedAt = 0
  if (airing != null) entry.airing = airing
  writeDisk(malId, entry)
  return entry.flags
}

function startRefresh(malId: number, entry: Entry): Promise<Map<number, EpisodeFlags>> {
  const s = state()
  let pending = s.inflight.get(malId)
  if (!pending) {
    pending = refresh(malId, entry)
      .catch((err) => {
        logEvent("jikan", "refresh failed", { malId, error: String(err) })
        entry.failedAt = s.now()
        return entry.flags
      })
      .finally(() => s.inflight.delete(malId))
    s.inflight.set(malId, pending)
  }
  return pending
}

function copy(map: Map<number, EpisodeFlags>): Map<number, EpisodeFlags> {
  return new Map([...map].map(([ep, x]) => [ep, { ...x }]))
}

/**
 * Filler / recap flags for every episode of a MAL entry, keyed by episode
 * number. Cached on disk; stale data is returned at once while a refresh runs
 * in the background. Never throws; an empty map when nothing is known.
 */
export async function getEpisodeFlags(malId: number): Promise<Map<number, EpisodeFlags>> {
  try {
    if (!Number.isInteger(malId) || malId <= 0) return new Map()
    const s = state()
    const entry = entryFor(malId)
    const now = s.now()
    if (entry.fetchedAt > 0 && now - entry.fetchedAt < ttlOf(entry)) return copy(entry.flags)
    if (now - entry.failedAt < FAILURE_BACKOFF_MS) return copy(entry.flags)
    const pending = startRefresh(malId, entry)
    if (entry.fetchedAt > 0) return copy(entry.flags) // stale: refresh in the background
    return copy(await pending)
  } catch (err) {
    logEvent("jikan", "flags lookup failed", { malId, error: String(err) })
    return new Map()
  }
}

// ------------------------------------------------------------------- queries

function wanted(flags: EpisodeFlags | undefined, opts: SkipOptions): boolean {
  if (!flags) return false
  return (opts.filler && flags.filler) || (opts.recap && flags.recap)
}

/**
 * Whether a Cinemeta episode is filler or a recap (as asked for in `opts`).
 * false whenever anything is unknown: never skip on doubt. Never throws.
 */
export async function isSkippable(
  imdbId: string,
  season: number,
  episode: number,
  opts: SkipOptions,
  hints?: AnimeIdsHints,
): Promise<boolean> {
  try {
    if (!opts?.filler && !opts?.recap) return false
    const ids = await lookupAnimeIds(imdbId, season, episode, hints)
    if (!ids?.malId || !ids.episodeInEntry) return false
    const flags = await getEpisodeFlags(ids.malId)
    return wanted(flags.get(ids.episodeInEntry), opts)
  } catch {
    return false
  }
}

export function episodeKey(season: number, episode: number): string {
  return `${season}:${episode}`
}

/**
 * The "season:episode" keys of the episodes to leave out, as asked for in
 * `opts`. Looks each episode up with lookupAnimeIds and fetches each MAL entry
 * involved once. Returns what is known after `opts.budgetMs` (4 s); the rest
 * keeps loading into the cache for next time. Never throws.
 */
export async function skippableEpisodes(
  imdbId: string,
  episodes: EpisodeRef[],
  opts: SkipOptions,
  hints?: Pick<AnimeIdsHints, "tvdbId">,
): Promise<Set<string>> {
  const found = new Set<string>()
  try {
    if ((!opts?.filler && !opts?.recap) || !Array.isArray(episodes) || !episodes.length) return found
    const queue: Array<{ key: string; season: number; episode: number; hints: AnimeIdsHints }> = []
    const seen = new Set<string>()
    for (const ep of episodes) {
      if (!ep || !Number.isInteger(ep.season) || !Number.isInteger(ep.episode) || ep.episode <= 0) continue
      const key = episodeKey(ep.season, ep.episode)
      if (seen.has(key)) continue
      seen.add(key)
      queue.push({
        key,
        season: ep.season,
        episode: ep.episode,
        hints: {
          ...(hints?.tvdbId ? { tvdbId: hints.tvdbId } : {}),
          ...(ep.absoluteEpisode ? { absoluteEpisode: ep.absoluteEpisode } : {}),
        },
      })
    }

    const perEntry = new Map<number, Promise<Map<number, EpisodeFlags>>>()
    let stopped = false
    const check = async (item: (typeof queue)[number]) => {
      try {
        const ids = await lookupAnimeIds(imdbId, item.season, item.episode, item.hints)
        if (!ids?.malId || !ids.episodeInEntry) return
        let flags = perEntry.get(ids.malId)
        if (!flags) {
          if (stopped) return // past the budget: start no new downloads
          flags = getEpisodeFlags(ids.malId)
          perEntry.set(ids.malId, flags)
        }
        if (wanted((await flags).get(ids.episodeInEntry), opts)) found.add(item.key)
      } catch {
        // unknown: not skipped
      }
    }
    const run = async () => {
      // The first lookup alone loads the id list and the show's Cinemeta
      // details once; then a few at a time.
      let next = 0
      if (queue.length) await check(queue[next++])
      const worker = async () => {
        while (!stopped && next < queue.length) await check(queue[next++])
      }
      await Promise.all(Array.from({ length: Math.min(LOOKUP_CONCURRENCY, queue.length) }, worker))
    }

    const budget = typeof opts.budgetMs === "number" && opts.budgetMs >= 0 ? opts.budgetMs : DEFAULT_BUDGET_MS
    let timer: ReturnType<typeof setTimeout> | undefined
    const timedOut = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), budget)
    })
    const outcome = await Promise.race([run().then(() => "done" as const), timedOut])
    clearTimeout(timer)
    if (outcome === "timeout") {
      stopped = true
      logEvent("jikan", "filler lookup ran past its budget", { imdbId, known: found.size })
    }
    return new Set(found)
  } catch {
    return new Set(found)
  }
}

/** For tests only. */
export const __jikanTesting = {
  reset(): void {
    globalForJikan.__nightscreenJikan = freshState()
  },
  setNow(now: () => number): void {
    state().now = now
  },
  setTimeoutMs(ms: number): void {
    state().timeoutMs = ms
  },
  /** Every refresh in progress. */
  async pending(): Promise<void> {
    await Promise.all([...state().inflight.values()])
  },
  cachePath,
}
