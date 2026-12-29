import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import { lookupAnimeIds } from "@/lib/anime-ids"
import type { UpcomingEvent, UpcomingResponse } from "@/lib/lineup-contract"
import { logEvent } from "@/lib/log"
import { mapWithConcurrency } from "@/lib/lists"
import { dataPath } from "@/lib/paths"
import { readStore } from "@/lib/store"
import { tmdbUpcoming } from "@/lib/tmdb"
import type { AppStore } from "@/lib/types"
import { animeUpcoming } from "@/lib/upcoming-anilist"

type SeasonDate = Pick<UpcomingEvent, "date" | "season" | "precision" | "finale">
type Cached = { key: string; catalogId: string; refreshedAt: string; dates: SeasonDate[] }
const shared = globalThis as typeof globalThis & {
  __upcoming?: { signature: string; pending: Promise<UpcomingResponse> }
}

function localDay(date: Date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map(n => String(n).padStart(2, "0")).join("-")
}

const formats = {
  day: /^\d{4}-\d\d-\d\d$/,
  month: /^\d{4}-(?:0[1-9]|1[0-2])$/,
  year: /^\d{4}$/,
}

function validDate(item: SeasonDate) {
  return Number.isInteger(item?.season) && item.season > 0 &&
    typeof item.date === "string" && Object.hasOwn(formats, item.precision) && formats[item.precision].test(item.date) &&
    (item.precision !== "day" || (Number.isFinite(Date.parse(item.date)) &&
      new Date(item.date).toISOString().startsWith(item.date))) &&
    (item.finale === undefined || typeof item.finale === "boolean")
}

async function readCache(file: string) {
  const cache = new Map<string, Cached>()
  try {
    const rows = JSON.parse(await fs.readFile(file, "utf8"))
    if (Array.isArray(rows)) {
      for (const row of rows) {
        if (typeof row?.key === "string" && typeof row.catalogId === "string" &&
            typeof row.refreshedAt === "string" && Number.isFinite(Date.parse(row.refreshedAt)) &&
            Array.isArray(row.dates) && row.dates.every(validDate)) cache.set(row.key, row)
      }
    }
  } catch {
    // A missing or unreadable cache is a cold start.
  }
  return cache
}

async function writeCache(file: string, rows: Cached[]) {
  try {
    await fs.mkdir(path.dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    await fs.writeFile(tmp, JSON.stringify(rows), { mode: 0o600 })
    await fs.rename(tmp, file)
  } catch {
    logEvent("upcoming", "cache write failed")
  }
}

function shelf(store: AppStore) {
  const keyId = createHash("sha256").update(store.policy.tmdbKey ?? "").digest("hex")
  return store.shows.map(({ id, imdbId, name, kind }) => {
    const override = Object.hasOwn(store.upcomingMatches ?? {}, id) ? store.upcomingMatches?.[id] : undefined
    const key = JSON.stringify([id, imdbId, kind, override, keyId])
    return { id, imdbId, name, kind, override, key }
  })
}

type Shelf = ReturnType<typeof shelf>

async function resolveCatalog(show: Shelf[number]): Promise<string> {
  if (show.override) return show.override
  const ids = show.kind === "movie"
    ? await lookupAnimeIds(show.imdbId)
    : await lookupAnimeIds(show.imdbId, 1, 1)
  return ids?.anilistId ? `anilist:${ids.anilistId}` : show.imdbId
}

async function refresh(shows: Shelf, tmdbKey?: string): Promise<UpcomingResponse> {
  const file = dataPath("cache/upcoming.json")
  const cache = await readCache(file)
  const now = new Date()
  const today = localDay(now)
  const due = shows.filter(({ key }) => {
    const entry = cache.get(key)
    return !entry || localDay(new Date(entry.refreshedAt)) !== today
  })
  let stale = false
  if (due.length) {
    const ids = await mapWithConcurrency(due, 6, resolveCatalog)
    const roots = ids.filter(id => id.startsWith("anilist:")).map(id => Number(id.slice(8)))
    const anime = animeUpcoming(roots).catch(() => null)
    await mapWithConcurrency(due.map((show, i) => ({ show, catalogId: ids[i] })), 6, async ({ show, catalogId }) => {
      const dates = catalogId.startsWith("anilist:")
        ? (await anime)?.get(Number(catalogId.slice(8)))
        : show.kind === "movie" && !show.override ? [] : await tmdbUpcoming(catalogId, tmdbKey).catch(() => null)
      if (!dates) {
        stale = true
        return
      }
      cache.set(show.key, {
        key: show.key, catalogId, dates: dates.filter(validDate), refreshedAt: now.toISOString(),
      })
    })
  }

  const rows: Cached[] = []
  const events: UpcomingEvent[] = []
  for (const show of shows) {
    const row = cache.get(show.key)
    if (!row) continue
    rows.push(row)
    for (const { date, season, precision, finale } of row.dates) {
      if (date < today.slice(0, date.length)) continue
      events.push({
        date, season, precision, ...(finale ? { finale } : {}),
        showId: show.id, imdbId: show.imdbId, title: show.name,
        matchOverridden: !!show.override, catalogId: row.catalogId,
      })
    }
  }
  if (stale && !rows.length) throw new Error("upcoming_unavailable")
  if (due.length || rows.length !== cache.size) await writeCache(file, rows)
  const rank = { day: 0, month: 1, year: 2 }
  events.sort((a, b) => rank[a.precision] - rank[b.precision] || a.date.localeCompare(b.date))
  return { events, refreshedAt: rows.map(row => row.refreshedAt).sort()[0] ?? null, stale }
}

export async function getUpcoming(): Promise<UpcomingResponse> {
  const store = await readStore()
  const shows = shelf(store)
  const signature = JSON.stringify(shows)
  const active = shared.__upcoming
  if (active) {
    if (active.signature === signature) return active.pending
    await active.pending.catch(() => {})
    return getUpcoming()
  }
  const pending = refresh(shows, store.policy.tmdbKey).finally(() => { delete shared.__upcoming })
  shared.__upcoming = { signature, pending }
  return pending
}
