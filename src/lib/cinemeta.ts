import { episodeCode } from "@/lib/labels"
import { interleave, settleLists } from "@/lib/lists"
import type { Episode } from "@/lib/types"

const META_BASE = "https://v3-cinemeta.strem.io"
/**
 * Cinemeta sometimes hangs instead of failing. Without a limit, picking the
 * next episode would wait forever and TV mode would sit on a blank screen.
 */
const FETCH_TIMEOUT_MS = 15_000

function cinemetaFetch(url: string): Promise<Response> {
  return fetch(url, { next: { revalidate: 3600 }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
}

export type CinemetaSearchHit = {
  id: string
  imdb_id?: string
  type: string
  name: string
  poster?: string
  background?: string
  releaseInfo?: string
  genres?: string[]
  imdbRating?: string
}

export type CinemetaSeriesMeta = {
  id: string
  imdb_id?: string
  name: string
  poster?: string
  background?: string
  year?: string
  runtime?: string
  description?: string
  videos?: Array<{
    id: string
    name?: string
    runtime?: string
    season?: number
    episode?: number
    number?: number
  }>
}

/**
 * Minutes from Cinemeta's runtime text: "24 min", "130 min", "1h", "2h 10min".
 * Hours and minutes are added up, so a long film isn't cut to its minutes part.
 */
function parseRuntimeMinutes(runtime?: string, fallback = 24): number {
  if (typeof runtime !== "string") return fallback
  const hours = runtime.match(/(\d+)\s*h/i)
  const minutes = runtime.match(/(\d+)\s*m/i)
  const total = (hours ? Number(hours[1]) * 60 : 0) + (minutes ? Number(minutes[1]) : 0)
  return total > 0 ? total : fallback
}

/** A series' runtime is meant per episode, but IMDb sometimes lists the whole run ("600 min"); no episode is that long. */
function seriesRuntimeMinutes(runtime?: string, fallback = 24): number {
  const minutes = parseRuntimeMinutes(runtime, fallback)
  return minutes > 180 ? fallback : minutes
}

/** A Cinemeta catalog page: the search results for `query`, or the popular list (with an optional genre). */
export async function searchCatalog(
  type: "series" | "movie",
  query: string,
): Promise<CinemetaSearchHit[]> {
  const q = query.trim()
  if (!q) return []
  return catalog(type, `search=${encodeURIComponent(q)}`)
}

export function popularCatalog(type: "series" | "movie", genre?: string): Promise<CinemetaSearchHit[]> {
  return catalog(type, genre ? `genre=${encodeURIComponent(genre)}` : undefined)
}

async function catalog(type: "series" | "movie", extra?: string): Promise<CinemetaSearchHit[]> {
  const url = `${META_BASE}/catalog/${type}/top${extra ? `/${extra}` : ""}.json`
  const res = await cinemetaFetch(url)
  if (!res.ok) {
    throw new Error(`Cinemeta ${type} catalog failed (${res.status})`)
  }
  const data = (await res.json()) as { metas?: CinemetaSearchHit[] }
  return (data.metas ?? []).filter((m) => m.type === type)
}

/** Shows and films matching `query`, taking turns so neither drowns out the other. */
export async function searchTitles(query: string): Promise<CinemetaSearchHit[]> {
  return interleave(
    await settleLists([searchCatalog("series", query), searchCatalog("movie", query)]),
  )
}

export async function getMovieMeta(imdbId: string): Promise<CinemetaSeriesMeta> {
  const id = imdbId.trim()
  const url = `${META_BASE}/meta/movie/${encodeURIComponent(id)}.json`
  const res = await cinemetaFetch(url)
  if (!res.ok) {
    throw new Error(`Cinemeta movie meta failed for ${id} (${res.status})`)
  }
  const data = (await res.json()) as { meta?: CinemetaSeriesMeta }
  if (!data.meta?.name) {
    throw new Error(`No movie metadata for ${id}`)
  }
  return data.meta
}

export function movieAsEpisode(meta: CinemetaSeriesMeta): Episode {
  return {
    id: `${meta.imdb_id || meta.id}:1:1`,
    season: 1,
    episode: 1,
    name: meta.name,
    runtimeMinutes: parseRuntimeMinutes(meta.runtime),
  }
}

export async function getSeriesMeta(imdbId: string): Promise<CinemetaSeriesMeta> {
  const id = imdbId.trim()
  const url = `${META_BASE}/meta/series/${encodeURIComponent(id)}.json`
  const res = await cinemetaFetch(url)
  if (!res.ok) {
    throw new Error(`Cinemeta meta failed for ${id} (${res.status})`)
  }
  const data = (await res.json()) as { meta?: CinemetaSeriesMeta }
  if (!data.meta) {
    throw new Error(`No metadata for ${id}`)
  }
  return data.meta
}

export function episodesFromMeta(
  meta: CinemetaSeriesMeta,
  opts?: { skipSpecials?: boolean },
): Episode[] {
  const skipSpecials = opts?.skipSpecials ?? true
  const runtimeMinutes = seriesRuntimeMinutes(meta.runtime, 0)
  const seen = new Set<string>()
  const episodes: Episode[] = []

  for (const video of meta.videos ?? []) {
    const season = video.season
    const episode = video.episode ?? video.number
    if (season == null || episode == null) continue
    if (skipSpecials && season <= 0) continue
    const id = video.id || `${meta.id}:${season}:${episode}`
    if (seen.has(id)) continue
    seen.add(id)
    episodes.push({
      id,
      season,
      episode,
      name: video.name || episodeCode(season, episode),
      runtimeMinutes: parseRuntimeMinutes(video.runtime, runtimeMinutes) || undefined,
    })
  }

  episodes.sort((a, b) => a.season - b.season || a.episode - b.episode)
  return episodes
}

export { parseRuntimeMinutes, seriesRuntimeMinutes }
