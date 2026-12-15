import { getTopAnimeWorldwide } from "@/lib/anilist"
import { popularCatalog, type CinemetaSearchHit } from "@/lib/cinemeta"
import { interleave, settleLists } from "@/lib/lists"
import type { MediaKind } from "@/lib/types"

export type DiscoverType = "all" | "anime" | "series" | "movie"
/** Popular is the order the catalogs give; year puts the newest first. */
export type DiscoverSort = "popular" | "year"

export type DiscoverHit = {
  imdbId: string
  name: string
  type: MediaKind
  poster?: string
  year?: number
  /** Out of 10. */
  score?: number
  genres?: string[]
}

export type DiscoverQuery = {
  type?: DiscoverType
  genre?: string
  sort?: DiscoverSort
  limit?: number
}

function yearOf(info?: string): number | undefined {
  const match = info?.match(/\d{4}/)
  return match ? Number(match[0]) : undefined
}

function fromCinemeta(hit: CinemetaSearchHit): DiscoverHit {
  const score = Number(hit.imdbRating)
  return {
    imdbId: hit.imdb_id || hit.id,
    name: hit.name,
    type: hit.type === "movie" ? "movie" : "series",
    poster: hit.poster,
    year: yearOf(hit.releaseInfo),
    score: Number.isFinite(score) && score > 0 ? score : undefined,
    genres: hit.genres,
  }
}

async function animeHits(limit: number): Promise<DiscoverHit[]> {
  return (await getTopAnimeWorldwide(limit)).map((hit) => ({
    imdbId: hit.imdbId,
    name: hit.name,
    type: hit.kind,
    poster: hit.poster,
    year: hit.year,
    score: hit.score != null ? Math.round(hit.score) / 10 : undefined,
    genres: hit.genres,
  }))
}

async function catalogHits(type: "series" | "movie", genre?: string): Promise<DiscoverHit[]> {
  return (await popularCatalog(type, genre)).map(fromCinemeta)
}

/** Popular shows and films, filtered by type and genre, in popularity order or newest first. */
export async function discover({ type = "all", genre, sort = "popular", limit = 40 }: DiscoverQuery = {}): Promise<DiscoverHit[]> {
  const wanted = genre?.trim().toLowerCase()
  const lists = await settleLists([
    ...(type === "all" || type === "anime" ? [animeHits(limit)] : []),
    ...(type === "all" || type === "series" ? [catalogHits("series", genre?.trim())] : []),
    ...(type === "all" || type === "movie" ? [catalogHits("movie", genre?.trim())] : []),
  ])

  const seen = new Set<string>()
  const hits = interleave(lists)
    .filter((hit) => !wanted || hit.genres?.some((g) => g.toLowerCase() === wanted))
    .filter((hit) => !seen.has(hit.imdbId) && seen.add(hit.imdbId))
    .slice(0, limit)

  if (sort === "year") hits.sort((a, b) => (b.year ?? 0) - (a.year ?? 0))
  return hits
}
