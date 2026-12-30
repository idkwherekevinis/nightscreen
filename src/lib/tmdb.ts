import type { UpcomingMatch } from "./lineup-contract"
import { seasonDates, seriesMatches, tmdbCredentials, validSeriesId, type SeasonDate } from "./tmdb-api"

export type { SeasonDate }

const hosted = "https://nightscreen.wherekevin.is/tmdb"

async function proxy(path: string) {
  const res = await fetch(`${hosted}/${path}`, { signal: AbortSignal.timeout(25000) })
  if (!res.ok) throw new Error(`TMDB proxy failed (${res.status})`)
  const data: unknown = await res.json()
  if (!Array.isArray(data)) throw new Error("Invalid TMDB proxy response")
  return data
}

export async function tmdbUpcoming(id: string, key?: string): Promise<SeasonDate[]> {
  if (!validSeriesId(id)) return []
  if (key) return seasonDates(id, tmdbCredentials(key))
  return proxy(`upcoming?${new URLSearchParams({ imdb: id })}`)
}

export async function searchTmdb(q: string, key?: string): Promise<UpcomingMatch[]> {
  const query = q.trim()
  if (!query || query.length > 200) return []
  if (key) return seriesMatches(query, tmdbCredentials(key))
  return proxy(`search?${new URLSearchParams({ q: query })}`)
}
