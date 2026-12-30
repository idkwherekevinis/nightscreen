import type { UpcomingEvent, UpcomingMatch } from "./lineup-contract"

export type SeasonDate = Pick<UpcomingEvent, "season" | "date" | "precision" | "finale">
type Credentials = { apiKey: string } | { token: string }

export function tmdbCredentials(key: string): Credentials {
  return /^[a-f0-9]{32}$/i.test(key) ? { apiKey: key } : { token: key }
}

export function validSeriesId(id: string) {
  return /^(tt\d{1,12}|tmdb:[1-9]\d{0,11})$/.test(id)
}

async function request(path: string, key: Credentials) {
  const url = new URL(`https://api.themoviedb.org/3/${path}`)
  const headers = new Headers()
  if ("apiKey" in key) url.searchParams.set("api_key", key.apiKey)
  else headers.set("Authorization", `Bearer ${key.token}`)
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(8000), redirect: "manual" })
  if (!res.ok) throw new Error(`TMDB failed (${res.status})`)
  const data: unknown = await res.json()
  if (!data || typeof data !== "object") throw new Error("Invalid TMDB response")
  return data
}

function precision(date: unknown): SeasonDate["precision"] | undefined {
  if (typeof date !== "string") return
  if (/^\d{4}$/.test(date)) return "year"
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(date)) return "month"
  if (/^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date))
      && new Date(date).toISOString().startsWith(date)) return "day"
}

async function findSeries(id: string, key: Credentials) {
  if (!validSeriesId(id)) throw new Error("Invalid series id")
  if (id.startsWith("tmdb:")) return id.slice(5)
  const found = await request(`find/${id}?external_source=imdb_id`, key)
  if (!("tv_results" in found) || !Array.isArray(found.tv_results)) throw new Error("Invalid TMDB match")
  if (!found.tv_results.length) return null
  if (!Number.isSafeInteger(found.tv_results[0]?.id)) throw new Error("Invalid TMDB id")
  return String(found.tv_results[0].id)
}

function eventFor(item: unknown, kind: "start" | "finale"): SeasonDate | undefined {
  if (!item || typeof item !== "object" || !("season_number" in item) || !("air_date" in item)) return
  if (kind === "finale" && (!("episode_type" in item) || item.episode_type !== "finale")) return
  const { season_number: season, air_date: date } = item
  if (typeof season !== "number" || !Number.isSafeInteger(season) || season <= 0 || typeof date !== "string") return
  const unit = precision(date)
  if (!unit) return
  const event = { season, date, precision: unit }
  return kind === "finale" ? { ...event, finale: true } : event
}

export async function seasonDates(id: string, key: Credentials): Promise<SeasonDate[]> {
  const series = await findSeries(id, key)
  if (!series) return []
  const show = await request(`tv/${series}`, key)
  if (!("seasons" in show) || !Array.isArray(show.seasons)) throw new Error("Invalid TMDB series")
  const dates: SeasonDate[] = []
  for (const season of show.seasons) {
    const start = eventFor(season, "start")
    if (start) dates.push(start)
  }

  const last = "last_episode_to_air" in show && eventFor(show.last_episode_to_air, "finale")
  if (last) dates.push(last)
  const next = "next_episode_to_air" in show && show.next_episode_to_air
  const upcoming = eventFor(next, "finale")
  if (upcoming) return [...dates, upcoming]
  if (!next || typeof next !== "object" || !("season_number" in next)) return dates
  const season = next.season_number
  if (typeof season !== "number" || !Number.isSafeInteger(season) || season <= 0) return dates
  const details = await request(`tv/${series}/season/${season}`, key)
  if (!("episodes" in details) || !Array.isArray(details.episodes)) throw new Error("Invalid TMDB season")
  for (const episode of details.episodes) {
    const event = eventFor(episode, "finale")
    if (event) dates.push(event)
  }
  return dates
}

export async function seriesMatches(q: string, key: Credentials): Promise<UpcomingMatch[]> {
  const data = await request(`search/tv?${new URLSearchParams({ query: q })}`, key)
  if (!("results" in data) || !Array.isArray(data.results)) throw new Error("Invalid TMDB search")
  const matches: UpcomingMatch[] = []
  for (const { id, name, first_air_date, poster_path } of data.results) {
    if (!Number.isSafeInteger(id) || id <= 0 || typeof name !== "string" || !name.trim()) continue
    matches.push({
      catalogId: `tmdb:${id}`,
      title: name,
      year: precision(first_air_date) ? Number(first_air_date.slice(0, 4)) : null,
      poster: typeof poster_path === "string" && poster_path.startsWith("/")
        ? `https://image.tmdb.org/t/p/w185${poster_path}` : null,
    })
  }
  return matches
}
