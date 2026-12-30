import type { AllowlistedShow, Episode, EpisodeOrder, PlaybackPolicy } from "@/lib/types"

/**
 * Per-show settings: which seasons, in order or random, how many in a row,
 * and episodes never to pick. Pure functions only, so the panel can use the
 * same parsing and wording as the server.
 */

export const MAX_SEASON = 500
export const MAX_SEASONS_LISTED = 100
export const MIN_BINGE = 1
export const MAX_BINGE = 12
/** Enough for a long show; keeps the store and every status poll small. */
export const MAX_EXCLUDED = 500
const EPISODE_ID = /^[A-Za-z0-9:_.-]{1,80}$/

type SeasonFilter = Pick<AllowlistedShow, "seasons" | "fromSeason" | "toSeason">
type ShowSettings = SeasonFilter & Pick<AllowlistedShow, "order" | "bingeCount" | "excludedEpisodes">

/** The order a show plays in: its own setting, else Behavior's. */
export function effectiveOrder(show: Pick<AllowlistedShow, "order">, policy: Pick<PlaybackPolicy, "mode">): EpisodeOrder {
  return show.order ?? (policy.mode === "random-episode" ? "random" : "inOrder")
}

/** Episodes in a row for a show: its own setting, else Behavior's. */
export function effectiveBinge(
  show: Pick<AllowlistedShow, "bingeCount"> | undefined,
  policy: Pick<PlaybackPolicy, "bingeCount">,
): number {
  return Math.max(1, show?.bingeCount ?? policy.bingeCount)
}

export function episodeMinutes(show: AllowlistedShow, episode?: Episode): number {
  return episode?.runtimeMinutes || show.runtimeMinutes || 22
}

/** True when the show's season settings let this season play. */
export function seasonAllowed(show: SeasonFilter, season: number): boolean {
  if (show.seasons && show.seasons.length > 0) return show.seasons.includes(season)
  if (show.fromSeason !== undefined && season < show.fromSeason) return false
  if (show.toSeason !== undefined && season > show.toSeason) return false
  return true
}

/** True when the show's settings let this episode be picked. */
export function episodeAllowed(
  show: SeasonFilter & Pick<AllowlistedShow, "kind" | "excludedEpisodes">,
  episode: Pick<Episode, "id" | "season">,
): boolean {
  if (show.excludedEpisodes?.includes(episode.id)) return false
  // Seasons mean nothing for a film.
  return show.kind === "movie" || seasonAllowed(show, episode.season)
}

/** The show's episodes that its settings let play. */
export function playableEpisodes(
  show: SeasonFilter & Pick<AllowlistedShow, "kind" | "excludedEpisodes">,
  episodes: Episode[],
): Episode[] {
  return episodes.filter((episode) => episodeAllowed(show, episode))
}

/** Seasons as typed in the panel: "" or "all", "2", "1-3", "3+", "up to 3", "1,3,5". */
export function formatSeasons(show: SeasonFilter): string {
  if (show.seasons && show.seasons.length > 0) return show.seasons.join(", ")
  const { fromSeason: from, toSeason: to } = show
  if (from !== undefined && to !== undefined) return from === to ? String(from) : `${from}-${to}`
  if (from !== undefined) return `${from}+`
  // Not "1-3": with no first season set, season 0 (specials) plays too.
  if (to !== undefined) return `up to ${to}`
  return ""
}

export type SeasonPatch = {
  seasons: number[] | null
  fromSeason: number | null
  toSeason: number | null
}

const CLEAR_SEASONS: SeasonPatch = { seasons: null, fromSeason: null, toSeason: null }

function seasonNumber(text: string): number | null {
  if (!/^\d{1,3}$/.test(text)) return null
  const n = Number(text)
  return n <= MAX_SEASON ? n : null
}

/**
 * Read what was typed in the Seasons box. Returns the fields to send, with
 * null meaning "clear", or an error to show. A range becomes from/to, a list
 * becomes seasons; one season is a range of one so it reads back as typed.
 */
export function parseSeasonText(input: string): SeasonPatch | { error: string } {
  const text = input.trim().toLowerCase().replace(/\s+/g, "")
  if (text === "" || text === "all") return CLEAR_SEASONS
  const upTo = text.match(/^(?:upto|-)(\d+)$/)
  if (upTo) {
    const to = seasonNumber(upTo[1]!)
    return to === null ? seasonError() : { ...CLEAR_SEASONS, toSeason: to }
  }
  const open = text.match(/^(\d+)\+$/)
  if (open) {
    const from = seasonNumber(open[1]!)
    return from === null ? seasonError() : { ...CLEAR_SEASONS, fromSeason: from }
  }
  const range = text.match(/^(\d+)(?:-(\d+))?$/)
  if (range) {
    const from = seasonNumber(range[1]!)
    const to = range[2] === undefined ? from : seasonNumber(range[2])
    if (from === null || to === null) return seasonError()
    if (from > to) return { error: "The first season comes after the last one." }
    return { seasons: null, fromSeason: from, toSeason: to }
  }
  const parts = text.split(",").filter(Boolean)
  const list = parts.map(seasonNumber)
  if (list.length === 0 || list.some((n) => n === null)) return seasonError()
  return { ...CLEAR_SEASONS, seasons: normaliseSeasons(list as number[]) }
}

function seasonError() {
  return { error: `Use season numbers from 0 to ${MAX_SEASON}: 2, 1-3, 3+, up to 3 or 1,3,5.` }
}

function normaliseSeasons(list: number[]): number[] {
  return [...new Set(list)].sort((a, b) => a - b).slice(0, MAX_SEASONS_LISTED)
}

function isSeason(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_SEASON
}

export type SettingsPatch = Partial<{
  seasons: number[] | null
  fromSeason: number | null
  toSeason: number | null
  order: EpisodeOrder | null
  bingeCount: number | null
  excludedEpisodes: string[]
}>

/**
 * Check per-show settings from a request body. Only keys that are present are
 * returned; null clears a setting. Anything malformed is an error rather than
 * silently ignored, so the panel can say what was wrong.
 */
export function validateSettingsPatch(raw: Record<string, unknown>): SettingsPatch | { error: string } {
  const out: SettingsPatch = {}
  if ("seasons" in raw) {
    const value = raw.seasons
    if (value === null || (Array.isArray(value) && value.length === 0)) out.seasons = null
    else if (Array.isArray(value) && value.length <= MAX_SEASONS_LISTED && value.every(isSeason)) {
      out.seasons = normaliseSeasons(value)
    } else return { error: `seasons must be a list of season numbers from 0 to ${MAX_SEASON}` }
  }
  for (const key of ["fromSeason", "toSeason"] as const) {
    if (!(key in raw)) continue
    const value = raw[key]
    if (value === null) out[key] = null
    else if (isSeason(value)) out[key] = value
    else return { error: `${key} must be a season number from 0 to ${MAX_SEASON}, or null` }
  }
  if ("order" in raw) {
    const value = raw.order
    if (value === null || value === "random" || value === "inOrder") out.order = value
    else return { error: 'order must be "random", "inOrder" or null' }
  }
  if ("bingeCount" in raw) {
    const value = raw.bingeCount
    if (value === null) out.bingeCount = null
    else if (typeof value === "number" && Number.isInteger(value) && value >= MIN_BINGE && value <= MAX_BINGE) {
      out.bingeCount = value
    } else return { error: `bingeCount must be a whole number from ${MIN_BINGE} to ${MAX_BINGE}, or null` }
  }
  if ("excludedEpisodes" in raw) {
    const value = raw.excludedEpisodes
    if (
      Array.isArray(value) &&
      value.length <= MAX_EXCLUDED &&
      value.every((id) => typeof id === "string" && EPISODE_ID.test(id))
    ) {
      out.excludedEpisodes = [...new Set(value as string[])]
    } else return { error: "excludedEpisodes must be a list of episode ids" }
  }
  return out
}

/** Apply checked settings to a show. Setting a list clears a range and the other way round. */
export function applySettingsPatch(show: ShowSettings, patch: SettingsPatch): { error: string } | null {
  if (patch.seasons) {
    // A list wins over a range sent with it.
    show.seasons = patch.seasons
    delete show.fromSeason
    delete show.toSeason
  } else {
    if (patch.seasons === null) delete show.seasons
    if (patch.fromSeason !== undefined) setOptional(show, "fromSeason", patch.fromSeason ?? undefined)
    if (patch.toSeason !== undefined) setOptional(show, "toSeason", patch.toSeason ?? undefined)
    if (patch.fromSeason != null || patch.toSeason != null) delete show.seasons
  }
  if (patch.order !== undefined) setOptional(show, "order", patch.order ?? undefined)
  if (patch.bingeCount !== undefined) setOptional(show, "bingeCount", patch.bingeCount ?? undefined)
  if (patch.excludedEpisodes !== undefined) {
    setOptional(show, "excludedEpisodes", patch.excludedEpisodes.length > 0 ? patch.excludedEpisodes : undefined)
  }
  if (show.fromSeason !== undefined && show.toSeason !== undefined && show.fromSeason > show.toSeason) {
    return { error: "fromSeason comes after toSeason" }
  }
  return null
}

function setOptional<K extends keyof ShowSettings>(show: ShowSettings, key: K, value: ShowSettings[K] | undefined) {
  if (value === undefined) delete show[key]
  else show[key] = value
}

/** Add an episode to the never-pick list, keeping the newest MAX_EXCLUDED. */
export function excludeEpisode(show: Pick<AllowlistedShow, "excludedEpisodes">, episodeId: string) {
  const list = (show.excludedEpisodes ?? []).filter((id) => id !== episodeId)
  show.excludedEpisodes = [...list, episodeId].slice(-MAX_EXCLUDED)
}

/**
 * Settings from an imported shelf file. Bad values are dropped, not fatal, so
 * one odd entry doesn't stop the rest of the shelf from importing.
 */
export function importSettings(row: Record<string, unknown>): ShowSettings {
  const patch: SettingsPatch = {}
  for (const key of ["seasons", "fromSeason", "toSeason", "order", "bingeCount", "excludedEpisodes"] as const) {
    if (!(key in row)) continue
    const checked = validateSettingsPatch({ [key]: row[key] })
    if (!("error" in checked)) Object.assign(patch, checked)
  }
  const out: ShowSettings = {}
  if (applySettingsPatch(out, patch)) {
    // A range that runs backwards: keep the rest.
    delete out.fromSeason
    delete out.toSeason
  }
  return out
}
