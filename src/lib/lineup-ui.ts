import type {
  Lineup,
  LineupEntry,
  LineupHours,
  LineupRequest,
  UpcomingEvent,
} from "@/lib/lineup-contract"
import { channelHasShow } from "@/lib/channels"
import type { AllowlistedShow, Channel } from "@/lib/types"

export const LINEUP_HOURS: LineupHours[] = [2, 3, 4, 6]

export type LineupDraft = LineupEntry | { showId: string; source: "channel" | "shelf" }

export function lineupHoursOf(value: unknown): LineupHours {
  return value === 2 || value === 3 || value === 4 || value === 6 ? value : 4
}

export function lineupPath(channelId: string | null): string {
  return channelId ? `/api/lineup?channel=${encodeURIComponent(channelId)}` : "/api/lineup"
}

export function isNewBatch(entry: LineupDraft): entry is { showId: string; source: "channel" | "shelf" } {
  return !("id" in entry)
}

/** Drop computed fields so a save never sends times the server owns. */
export function forSave(entry: LineupDraft): LineupDraft {
  if (isNewBatch(entry)) return { showId: entry.showId, source: entry.source }
  return {
    id: entry.id,
    showId: entry.showId,
    episodeIds: entry.episodeIds,
    kind: entry.kind,
    season: entry.season,
    startEpisode: entry.startEpisode,
    endEpisode: entry.endEpisode,
    durationMinutes: entry.durationMinutes,
    source: entry.source,
    status: entry.status,
  }
}

export function playingFirst<T extends LineupDraft>(entries: T[]): T[] {
  const playing = entries.find((entry) => "status" in entry && entry.status === "playing")
  if (!playing) return entries
  return [playing, ...entries.filter((entry) => entry !== playing)]
}

export function saveRequest(lineup: Lineup, visible: LineupDraft[], reserve: LineupDraft[]): LineupRequest {
  return {
    channelId: lineup.channelId,
    revision: lineup.revision,
    entries: playingFirst([...visible, ...reserve]).map(forSave) as LineupRequest["entries"],
  }
}

export function lockedCount(entries: LineupEntry[]): number {
  return entries[0]?.status === "playing" ? 1 : 0
}

export function reorderLineup(lineup: Lineup, from: number, to: number): LineupRequest {
  const visible = [...lineup.entries]
  const min = lockedCount(visible)
  const last = visible.length - 1
  if (from < min || from > last) return saveRequest(lineup, visible, lineup.reserve)
  const dest = Math.max(min, Math.min(last, to))
  const [row] = visible.splice(from, 1)
  visible.splice(dest, 0, row)
  return saveRequest(lineup, visible, lineup.reserve)
}

export function insertLineup(
  lineup: Lineup,
  index: number,
  showId: string,
  source: "channel" | "shelf",
  windowFull: boolean,
  atEnd: boolean,
): LineupRequest {
  const visible: LineupDraft[] = [...lineup.entries]
  const reserve: LineupDraft[] = [...lineup.reserve]
  const batch = { showId, source }
  const min = lockedCount(lineup.entries)
  if (atEnd && windowFull && visible.length > min) {
    const displaced = visible.pop()!
    visible.push(batch)
    reserve.unshift(displaced)
  } else {
    const dest = Math.max(min, Math.min(visible.length, index))
    visible.splice(dest, 0, batch)
  }
  return saveRequest(lineup, visible, reserve)
}

export function swapLineup(
  lineup: Lineup,
  id: string,
  showId: string,
  source: "channel" | "shelf",
): LineupRequest {
  const visible: LineupDraft[] = lineup.entries.map((entry) =>
    entry.id === id && entry.status !== "playing" ? { showId, source } : entry,
  )
  return saveRequest(lineup, visible, lineup.reserve)
}

export function removeLineup(lineup: Lineup, id: string): LineupRequest {
  const visible = lineup.entries.filter((entry) => entry.id !== id || entry.status === "playing")
  return saveRequest(lineup, visible, lineup.reserve)
}

export function shuffleLineup(lineup: Lineup): LineupRequest {
  const playing = lineup.entries.filter((entry) => entry.status === "playing")
  return saveRequest(lineup, playing, [])
}

export function windowFull(lineup: Lineup, hours: LineupHours, now: number): boolean {
  const last = lineup.entries.at(-1)
  if (!last?.endsAt) return false
  return new Date(last.endsAt).getTime() >= now + hours * 60 * 60 * 1000
}

export function sourceFor(show: AllowlistedShow, channel: Channel | null): "channel" | "shelf" {
  if (!channel) return "channel"
  return channelHasShow(channel, show) ? "channel" : "shelf"
}

export function episodeLabel(entry: Pick<LineupEntry, "kind" | "episodeNumbers" | "startEpisode" | "endEpisode">, show?: AllowlistedShow): string {
  if (entry.kind === "movie" || show?.kind === "movie") {
    const year = show?.year?.match(/\d{4}/)?.[0]
    return year ? `Film · ${year}` : "Film"
  }
  const nums = entry.episodeNumbers?.length
    ? entry.episodeNumbers
    : entry.startEpisode != null
      ? range(entry.startEpisode, entry.endEpisode ?? entry.startEpisode)
      : []
  if (nums.length === 0) return ""
  const consecutive = nums.every((n, i) => i === 0 || n === nums[i - 1] + 1)
  if (!consecutive) return nums.map((n) => `E${n}`).join(", ")
  return nums.length === 1 ? `E${nums[0]}` : `E${nums[0]}–${nums[nums.length - 1]}`
}

function range(start: number, end: number): number[] {
  const out: number[] = []
  for (let n = start; n <= end; n++) out.push(n)
  return out
}

export function formatClock(iso: string | undefined, fallbackMs?: number): string {
  const date = iso ? new Date(iso) : fallbackMs != null ? new Date(fallbackMs) : null
  if (!date || Number.isNaN(date.getTime())) return ""
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`
}

export function formatDuration(minutes: number): string {
  const m = Math.max(0, Math.round(minutes))
  if (m < 60) return `${m} min`
  const hours = Math.floor(m / 60)
  const rest = m % 60
  return rest ? `${hours} hr ${rest} min` : `${hours} hr`
}

export function remainingMinutes(entry: LineupEntry, now: number): number {
  if (!entry.endsAt) return entry.durationMinutes
  return Math.max(0, Math.round((new Date(entry.endsAt).getTime() - now) / 60000))
}

export function progressRatio(entry: LineupEntry, now: number): number {
  if (!entry.startsAt || !entry.endsAt) return 0
  const start = new Date(entry.startsAt).getTime()
  const end = new Date(entry.endsAt).getTime()
  if (end <= start) return 0
  return Math.min(1, Math.max(0, (now - start) / (end - start)))
}

/** Preview start times after a local reorder, using each batch's duration. */
export function previewStarts(entries: LineupEntry[], now: number): string[] {
  let t = now
  return entries.map((entry, index) => {
    if (index === 0 && entry.status === "playing" && entry.startsAt) {
      const start = entry.startsAt
      t = entry.endsAt ? new Date(entry.endsAt).getTime() : now + remainingMinutes(entry, now) * 60000
      return start
    }
    const start = new Date(t).toISOString()
    t += entry.durationMinutes * 60000
    return start
  })
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
const FULL_MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
]

export function dayLabel(date: Date): string {
  return `${DAYS[date.getDay()]} ${MONTHS[date.getMonth()]} ${date.getDate()}`
}

function localDay(date: Date): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())
}

export function dayDiff(date: Date, now: Date): number {
  return Math.round((localDay(date) - localDay(now)) / 86400000)
}

export function parseEventDate(event: Pick<UpcomingEvent, "date" | "precision">): Date | null {
  if (event.precision === "day") {
    const [y, m, d] = event.date.split("-").map(Number)
    if (!y || !m || !d) return null
    return new Date(y, m - 1, d)
  }
  if (event.precision === "month") {
    const [y, m] = event.date.split("-").map(Number)
    if (!y || !m) return null
    return new Date(y, m - 1, 1)
  }
  const y = Number(event.date)
  return y ? new Date(y, 0, 1) : null
}

export function isPastEvent(event: UpcomingEvent, now: Date): boolean {
  if (event.precision === "day") {
    const date = parseEventDate(event)
    return !date || dayDiff(date, now) < 0
  }
  if (event.precision === "month") {
    const [y, m] = event.date.split("-").map(Number)
    return y < now.getFullYear() || (y === now.getFullYear() && m < now.getMonth() + 1)
  }
  return Number(event.date) < now.getFullYear()
}

export function relativeDay(event: UpcomingEvent, now: Date): string | null {
  if (event.precision !== "day") return null
  const date = parseEventDate(event)
  if (!date) return null
  const n = dayDiff(date, now)
  if (n === 0) return "today"
  if (n === 1) return "tomorrow"
  return `in ${n} days`
}

export function upcomingSentence(event: UpcomingEvent, now: Date): string {
  const season = event.finale ? " season finale" : ` season ${event.season}`
  const starts = event.finale ? "" : " starts"
  if (event.precision === "day") {
    const date = parseEventDate(event)
    if (!date) return event.title
    return `${event.title}${season}${event.finale ? "" : " starts"} ${dayLabel(date)} · ${relativeDay(event, now)}`
  }
  if (event.precision === "month") {
    const [, m] = event.date.split("-").map(Number)
    return `${event.title}${season}${starts} ${FULL_MONTHS[m - 1]} ${event.date.slice(0, 4)}`
  }
  return `${event.title}${season}${event.finale ? " in " : " is coming in "}${event.date}`
}

export function groupUpcoming(events: UpcomingEvent[], now: Date): { thisMonth: UpcomingEvent[]; later: UpcomingEvent[] } {
  const rank = { day: 0, month: 1, year: 2 }
  const live = events
    .filter((event) => event.precision in rank)
    .filter((event) => !isPastEvent(event, now))
    .sort((a, b) => rank[a.precision] - rank[b.precision] || a.date.localeCompare(b.date))
  const thisMonth = (event: UpcomingEvent) => {
    if (event.precision !== "day") return false
    const date = parseEventDate(event)
    return !!date && date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth()
  }
  return { thisMonth: live.filter(thisMonth), later: live.filter((event) => !thisMonth(event)) }
}

export function updatedCaption(refreshedAt: string | null, now: Date): string {
  if (!refreshedAt) return ""
  const date = new Date(refreshedAt)
  if (Number.isNaN(date.getTime())) return ""
  return dayDiff(date, now) === 0 ? "updated today" : `updated ${dayLabel(date)}`
}

export function dateHeading(now: Date): string {
  return dayLabel(now)
}
