export type LineupHours = 2 | 3 | 4 | 6

export type LineupEntry = {
  id: string
  showId: string
  episodeIds: string[]
  kind: "series" | "movie"
  season: number | null
  startEpisode: number | null
  endEpisode: number | null
  durationMinutes: number
  source: "generated" | "channel" | "shelf"
  status: "playing" | "queued"
  /** Computed ISO timestamps. Ignored on save. */
  startsAt?: string
  endsAt?: string
  episodeNumbers?: number[]
}

/** GET /api/lineup?channel=<id> (omit channel for Everything), PUT success. */
export type Lineup = {
  channelId: string | null
  entries: LineupEntry[]
  reserve: LineupEntry[]
  updatedAt: string
  revision: number
}

/** PUT /api/lineup. Include reserve after visible entries. Send just showId
 * and source for a new batch. Keep the playing row first. */
export type LineupRequest = Pick<Lineup, "channelId" | "revision"> & {
  entries: (LineupEntry | { showId: string; source: "channel" | "shelf" })[]
}
export type LineupConflict = { error: "revision_conflict"; current: Lineup }

export type UpcomingEvent = {
  showId: string
  imdbId: string
  title: string
  season: number
  /** YYYY-MM-DD, YYYY-MM or YYYY. */
  date: string
  precision: "day" | "month" | "year"
  finale?: boolean
  matchOverridden: boolean
  catalogId: string
}

/** GET /api/upcoming */
export type UpcomingResponse = {
  events: UpcomingEvent[]
  refreshedAt: string | null
  stale: boolean
}
export type UpcomingUnavailable = { error: "upcoming_unavailable" }

/** GET /api/upcoming/match?q=<title> */
export type UpcomingMatch = {
  catalogId: string
  title: string
  year: number | null
  poster: string | null
}
export type UpcomingMatchResponse = { results: UpcomingMatch[] }
/** PUT /api/upcoming/match/:showId. null restores automatic matching. */
export type UpcomingMatchRequest = { catalogId: string | null }
export type UpcomingMatchSaved = UpcomingMatchRequest & { showId: string }

/** PUT /api/policy. Omit tmdbKey to keep it, send "" to clear it. */
export type LineupPolicyPatch = { lineupHours?: LineupHours; tmdbKey?: string }
export type LineupPolicyResponse = { lineupHours: LineupHours; tmdbKeySet: boolean }
export type InvalidTmdbKey = { error: "invalid_tmdb_key" }
