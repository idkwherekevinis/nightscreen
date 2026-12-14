import type { Episode } from "@/lib/types"

const META_BASE = "https://v3-cinemeta.strem.io"

export type CinemetaSearchHit = {
  id: string
  imdb_id?: string
  type: string
  name: string
  poster?: string
  background?: string
  releaseInfo?: string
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
    season?: number
    episode?: number
    number?: number
  }>
}

function parseRuntimeMinutes(runtime?: string): number {
  if (!runtime) return 24
  const match = runtime.match(/(\d+)\s*min/i)
  if (match) return Number(match[1])
  const hours = runtime.match(/(\d+)\s*h/i)
  if (hours) return Number(hours[1]) * 60
  return 24
}

export async function searchCatalog(
  type: "series" | "movie",
  query: string,
): Promise<CinemetaSearchHit[]> {
  const q = query.trim()
  if (!q) return []

  const url = `${META_BASE}/catalog/${type}/top/search=${encodeURIComponent(q)}.json`
  const res = await fetch(url, { next: { revalidate: 3600 } })
  if (!res.ok) {
    throw new Error(`Cinemeta ${type} search failed (${res.status})`)
  }
  const data = (await res.json()) as { metas?: CinemetaSearchHit[] }
  return (data.metas ?? []).filter((m) => m.type === type)
}

export async function searchSeries(query: string): Promise<CinemetaSearchHit[]> {
  return searchCatalog("series", query)
}

export async function getMovieMeta(imdbId: string): Promise<CinemetaSeriesMeta> {
  const id = imdbId.trim()
  const url = `${META_BASE}/meta/movie/${encodeURIComponent(id)}.json`
  const res = await fetch(url, { next: { revalidate: 3600 } })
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
  const res = await fetch(url, { next: { revalidate: 3600 } })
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
  const runtimeMinutes = parseRuntimeMinutes(meta.runtime)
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
      name: video.name || `S${season}E${episode}`,
      runtimeMinutes,
    })
  }

  episodes.sort((a, b) => a.season - b.season || a.episode - b.episode)
  return episodes
}

export { parseRuntimeMinutes }
