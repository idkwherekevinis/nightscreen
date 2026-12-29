import { parseChannels } from "@/lib/channels"
import { importSettings } from "@/lib/show-settings"
import type { AllowlistedShow, AppStore, Channel } from "@/lib/types"

export const SHELF_FORMAT = "nightscreen-shelf"
const MAX_SHOWS = 500
const ID_PATTERN = /^[a-z0-9][a-z0-9:_-]{2,39}$/i

export type ShelfFile = {
  upcomingMatches?: Record<string, string>
  format: typeof SHELF_FORMAT
  version: 1
  exportedAt: string
  shows: AllowlistedShow[]
  /** Channels made from these shows. Missing in files from before channels. */
  channels?: Channel[]
}

export function exportShelf(store: Pick<AppStore, "shows" | "channels" | "upcomingMatches">): ShelfFile {
  return {
    format: SHELF_FORMAT,
    version: 1,
    exportedAt: new Date().toISOString(),
    shows: store.shows,
    ...(store.upcomingMatches ? { upcomingMatches: store.upcomingMatches } : {}),
    ...(store.channels?.length ? { channels: store.channels } : {}),
  }
}

function webUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 600) return undefined
  try {
    const url = new URL(value)
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : undefined
  } catch {
    return undefined
  }
}

function text(value: unknown, max: number): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined
}

function num(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === "number" && Number.isFinite(value) ? value : fallback
  return Math.min(max, Math.max(min, n))
}

/** Turn one entry from a shelf file into a show, or null if it can't be used. */
export function parseShow(raw: unknown, now = new Date().toISOString()): AllowlistedShow | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const row = raw as Record<string, unknown>
  const imdbId = text(row.imdbId, 40)
  const name = text(row.name, 200)
  if (!imdbId || !ID_PATTERN.test(imdbId) || !name) return null
  const id = text(row.id, 40)
  const show: AllowlistedShow = {
    id: id && ID_PATTERN.test(id) ? id : imdbId,
    imdbId,
    // Missing means series, as everywhere else in Nightscreen.
    ...(row.kind === "movie" || row.kind === "series" ? { kind: row.kind } : {}),
    name,
    runtimeMinutes: Math.round(num(row.runtimeMinutes, 1, 600, 24)),
    enabled: row.enabled !== false,
    // Same range the shelf API allows: whole numbers 1 to 10.
    weight: Math.round(num(row.weight, 1, 10, 1)),
    episodeCount: Math.round(num(row.episodeCount, 0, 100_000, 0)),
    addedAt: text(row.addedAt, 40) && !Number.isNaN(Date.parse(row.addedAt as string))
      ? (row.addedAt as string)
      : now,
  }
  const poster = webUrl(row.poster)
  const background = webUrl(row.background)
  const year = text(row.year, 20)
  if (poster) show.poster = poster
  if (background) show.background = background
  if (year) show.year = year
  // Per-show settings travel with an exported shelf; bad ones are dropped.
  return Object.assign(show, importSettings(row))
}

export type ParsedShelf = {
  upcomingMatches?: Record<string, string>
  shows: AllowlistedShow[]
  skipped: number
  /** Channels in the file, checked; their show ids are checked against the shelf on import. */
  channels: Channel[]
}

/** Accepts an exported shelf or the plain { shows: [...] } of data/default-shelf.json. */
export function parseShelf(raw: unknown): ParsedShelf | null {
  if (!raw || typeof raw !== "object") return null
  const list = Array.isArray(raw) ? raw : (raw as { shows?: unknown }).shows
  if (!Array.isArray(list)) return null
  const seen = new Set<string>()
  const shows: AllowlistedShow[] = []
  let skipped = 0
  for (const item of list.slice(0, MAX_SHOWS)) {
    const show = parseShow(item)
    if (!show || seen.has(show.imdbId)) {
      skipped++
      continue
    }
    seen.add(show.imdbId)
    shows.push(show)
  }
  skipped += Math.max(0, list.length - MAX_SHOWS)
  const channels = Array.isArray(raw) ? [] : parseChannels((raw as { channels?: unknown }).channels)
  const matches = "upcomingMatches" in raw ? raw.upcomingMatches : null
  const parsed: ParsedShelf = { shows, skipped, channels }
  if (matches && typeof matches === "object") {
    const ids = new Set(shows.map((show) => show.id))
    parsed.upcomingMatches = Object.fromEntries(Object.entries(matches).filter(([id, value]) =>
      ids.has(id) && typeof value === "string" && /^(anilist|tmdb):[1-9]\d{0,9}$/.test(value),
    ))
  }
  return parsed
}

/** Add shows that aren't on the shelf yet, keeping existing ones as they are. */
export function mergeShelf(current: AllowlistedShow[], incoming: AllowlistedShow[]) {
  const have = new Set(current.map((s) => s.imdbId))
  const added = incoming.filter((s) => !have.has(s.imdbId))
  return { shows: [...current, ...added].slice(0, MAX_SHOWS), added: added.length }
}
