import { searchSeries } from "@/lib/cinemeta"
import fs from "fs/promises"
import path from "path"

export type TopAnimeHit = {
  anilistId: number
  imdbId: string
  name: string
  poster?: string
  score?: number
  popularity?: number
  year?: number
  format?: string
}

type AniListMedia = {
  id: number
  title?: { romaji?: string | null; english?: string | null }
  averageScore?: number | null
  popularity?: number | null
  seasonYear?: number | null
  format?: string | null
  coverImage?: { large?: string | null } | null
}

type DiskCache = {
  at: number
  hits: TopAnimeHit[]
}

const CACHE_TTL_MS = 12 * 60 * 60_000
const ANILIST = "https://graphql.anilist.co"
const CACHE_PATH = path.join(process.cwd(), "data", "top-anime-cache.json")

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

async function imdbViaCinemeta(name: string, alt?: string | null): Promise<string | null> {
  for (const q of [name, alt].filter((x): x is string => !!x?.trim())) {
    try {
      const hits = await searchSeries(q)
      if (hits.length === 0) continue
      const want = normalizeTitle(q)
      const exact = hits.find((h) => normalizeTitle(h.name) === want)
      const pick = exact ?? hits[0]!
      const id = (pick.imdb_id || pick.id || "").trim()
      if (id.startsWith("tt")) return id
    } catch {
      // try next query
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
  if (mem && Date.now() - mem.at < CACHE_TTL_MS && mem.hits.length >= Math.min(10, limit)) {
    return mem.hits.slice(0, limit)
  }

  const disk = await readDiskCache()
  if (disk && Date.now() - disk.at < CACHE_TTL_MS && disk.hits.length >= Math.min(10, limit)) {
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
    const imdbId = await imdbViaCinemeta(name, english && romaji && english !== romaji ? romaji : null)
    if (!imdbId) return null
    const hit: TopAnimeHit = {
      anilistId: m.id,
      imdbId,
      name,
      poster: m.coverImage?.large ?? undefined,
      score: m.averageScore ?? undefined,
      popularity: m.popularity ?? undefined,
      year: m.seasonYear ?? undefined,
      format: m.format ?? undefined,
    }
    return hit
  })

  const hits = mapped.filter((h): h is TopAnimeHit => h != null).slice(0, limit)
  if (hits.length === 0) {
    throw new Error("Could not map any AniList titles to IMDb")
  }
  const cache: DiskCache = { at: Date.now(), hits }
  globalForTop.__nightscreenTopAnime = cache
  void writeDiskCache(cache)
  return hits
}
