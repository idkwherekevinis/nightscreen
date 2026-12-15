import { searchCatalog, type CinemetaSearchHit } from "@/lib/cinemeta"
import { logEvent } from "@/lib/log"
import type { MediaKind } from "@/lib/types"
import fs from "fs/promises"
import path from "path"
import { dataPath } from "@/lib/paths"

export type TopAnimeHit = {
  anilistId: number
  imdbId: string
  name: string
  kind: MediaKind
  poster?: string
  score?: number
  popularity?: number
  year?: number
  format?: string
  genres?: string[]
}

type AniListMedia = {
  id: number
  title?: { romaji?: string | null; english?: string | null }
  averageScore?: number | null
  popularity?: number | null
  seasonYear?: number | null
  format?: string | null
  genres?: string[] | null
  coverImage?: { large?: string | null } | null
}

type DiskCache = {
  v: number
  at: number
  hits: TopAnimeHit[]
}

const CACHE_VERSION = 4

const CACHE_TTL_MS = 12 * 60 * 60_000
const ANILIST = "https://graphql.anilist.co"
const CACHE_PATH = dataPath("top-anime-cache.json")

const globalForTop = globalThis as typeof globalThis & {
  __nightscreenTopAnime?: DiskCache
}

async function readDiskCache(): Promise<DiskCache | null> {
  try {
    const text = await fs.readFile(CACHE_PATH, "utf8")
    return JSON.parse(text) as DiskCache
  } catch {
    return null
  }
}

async function writeDiskCache(cache: DiskCache): Promise<void> {
  try {
    await fs.mkdir(path.dirname(CACHE_PATH), { recursive: true })
    await fs.writeFile(CACHE_PATH, JSON.stringify(cache), "utf8")
  } catch {
    // non-fatal
  }
}

async function fetchAniListPage(page: number, perPage: number): Promise<AniListMedia[]> {
  const query = `
    query ($page: Int, $perPage: Int) {
      Page(page: $page, perPage: $perPage) {
        media(
          type: ANIME
          sort: POPULARITY_DESC
          isAdult: false
          format_in: [TV, TV_SHORT, ONA, MOVIE]
        ) {
          id
          title { romaji english }
          averageScore
          popularity
          seasonYear
          format
          genres
          coverImage { large }
        }
      }
    }
  `
  const res = await fetch(ANILIST, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ query, variables: { page, perPage } }),
    cache: "no-store",
  })
  if (!res.ok) {
    throw new Error(`AniList failed (${res.status})`)
  }
  const data = (await res.json()) as {
    data?: { Page?: { media?: AniListMedia[] } }
    errors?: Array<{ message?: string }>
  }
  if (data.errors?.length) {
    throw new Error(data.errors[0]?.message || "AniList error")
  }
  return data.data?.Page?.media ?? []
}

function normalizeTitle(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
}

/** "Attack on Titan Season 2" and "Final Season" are the same Stremio series. */
function seriesTitle(name: string): string {
  return name
    .replace(/\s+(season|part|cour)\s+\d+.*$/i, "")
    .replace(/\s+final season.*$/i, "")
    .replace(/\s+\d+(st|nd|rd|th)\s+season.*$/i, "")
    .trim()
}

function releaseYear(info?: string): number | null {
  const match = info?.match(/(\d{4})/)
  return match ? Number(match[1]) : null
}

function pickExactHit(hits: CinemetaSearchHit[], query: string, year?: number) {
  const want = normalizeTitle(seriesTitle(query))
  const exact = hits.filter((h) => normalizeTitle(h.name) === want)
  if (exact.length === 0) return null
  if (year == null) return exact[0]!
  return [...exact].sort((a, b) => {
    const ay = releaseYear(a.releaseInfo)
    const by = releaseYear(b.releaseInfo)
    const ad = ay == null ? 9999 : Math.abs(ay - year)
    const bd = by == null ? 9999 : Math.abs(by - year)
    return ad - bd
  })[0]!
}

async function imdbViaCinemeta(
  name: string,
  alt: string | null | undefined,
  year: number | undefined,
  format?: string | null,
): Promise<{ imdbId: string; kind: MediaKind } | null> {
  const queries = [seriesTitle(name), name, alt ? seriesTitle(alt) : null, alt].filter(
    (x): x is string => !!x?.trim(),
  )
  const seen = new Set<string>()
  const kinds: MediaKind[] = format === "MOVIE" ? ["movie", "series"] : ["series", "movie"]
  for (const q of queries) {
    const key = q.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    for (const kind of kinds) {
      try {
        const hits = await searchCatalog(kind, q)
        const pick = pickExactHit(hits, q, year)
        const id = (pick?.imdb_id || pick?.id || "").trim()
        if (!id.startsWith("tt")) {
          logEvent("match", "no exact title", {
            query: q,
            kind,
            year,
            top: hits.slice(0, 4).map((h) => ({ id: h.imdb_id || h.id, name: h.name, year: h.releaseInfo })),
          })
          continue
        }
        logEvent("match", "exact title", {
          query: q,
          kind,
          year,
          imdbId: id,
          name: pick?.name,
          release: pick?.releaseInfo,
        })
        return { imdbId: id, kind }
      } catch (err) {
        logEvent("match", "search failed", {
          query: q,
          kind,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }
  }
  return null
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let i = 0
  async function worker() {
    while (i < items.length) {
      const idx = i++
      out[idx] = await fn(items[idx]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()))
  return out
}

/** Worldwide popular anime (AniList) with IMDb ids for the Stremio shelf. */
export async function getTopAnimeWorldwide(limit = 40): Promise<TopAnimeHit[]> {
  const mem = globalForTop.__nightscreenTopAnime
  if (
    mem?.v === CACHE_VERSION &&
    Date.now() - mem.at < CACHE_TTL_MS &&
    mem.hits.length >= Math.min(10, limit)
  ) {
    return mem.hits.slice(0, limit)
  }

  const disk = await readDiskCache()
  if (
    disk?.v === CACHE_VERSION &&
    Date.now() - disk.at < CACHE_TTL_MS &&
    disk.hits.length >= Math.min(10, limit)
  ) {
    globalForTop.__nightscreenTopAnime = disk
    return disk.hits.slice(0, limit)
  }

  const media = await fetchAniListPage(1, Math.min(50, Math.max(limit + 10, 30)))
  // Cinemeta search is light; keep concurrency modest.
  const mapped = await mapWithConcurrency(media, 4, async (m) => {
    const english = m.title?.english
    const romaji = m.title?.romaji
    const name = english || romaji
    if (!name) return null
    const found = await imdbViaCinemeta(
      name,
      english && romaji && english !== romaji ? romaji : null,
      m.seasonYear ?? undefined,
      m.format,
    )
    if (!found) return null
    const hit: TopAnimeHit = {
      anilistId: m.id,
      imdbId: found.imdbId,
      kind: found.kind,
      name,
      poster: m.coverImage?.large ?? undefined,
      score: m.averageScore ?? undefined,
      popularity: m.popularity ?? undefined,
      year: m.seasonYear ?? undefined,
      format: m.format ?? undefined,
      genres: m.genres ?? undefined,
    }
    return hit
  })

  const seen = new Set<string>()
  const hits: TopAnimeHit[] = []
  for (const hit of mapped) {
    if (!hit || seen.has(hit.imdbId)) continue
    seen.add(hit.imdbId)
    hits.push(hit)
    if (hits.length >= limit) break
  }
  if (hits.length === 0) {
    throw new Error("Could not map any AniList titles to IMDb")
  }
  const cache: DiskCache = { v: CACHE_VERSION, at: Date.now(), hits }
  globalForTop.__nightscreenTopAnime = cache
  void writeDiskCache(cache)
  return hits
}
