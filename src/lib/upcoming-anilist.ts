import type { UpcomingEvent, UpcomingMatch } from "@/lib/lineup-contract"

type SeasonDate = Pick<UpcomingEvent, "season" | "date" | "precision" | "finale">
type FuzzyDate = { year: number | null; month: number | null; day: number | null }
type Media = {
  id: number
  title: { english: string | null; romaji: string | null }
  startDate: FuzzyDate
  coverImage?: { large: string | null }
  format?: string
  status?: string
  endDate?: FuzzyDate
  relations?: { edges: { relationType: string; node: { id: number; type: string } }[] }
}

async function mediaPage(query: string, variables: object): Promise<Media[]> {
  const res = await fetch("https://graphql.anilist.co", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  })
  if (!res.ok) throw new Error(`AniList failed (${res.status})`)
  const body = await res.json()
  const media = body?.data?.Page?.media
  if (body?.errors?.length || !Array.isArray(media) ||
      !media.every(item => Number.isSafeInteger(item?.id) && item.title && item.startDate)) {
    throw new Error("Invalid AniList response")
  }
  return media
}

export async function searchAniList(q: string): Promise<UpcomingMatch[]> {
  const media = await mediaPage(`
    query ($q: String!) {
      Page(perPage: 10) {
        media(search: $q, type: ANIME, isAdult: false, format_in: [TV, TV_SHORT, ONA]) {
          id title { english romaji } startDate { year } coverImage { large }
        }
      }
    }`, { q })
  return media.flatMap(item => {
    const title = item.title.english || item.title.romaji
    return title ? [{
      catalogId: `anilist:${item.id}`, title,
      year: item.startDate.year, poster: item.coverImage?.large ?? null,
    }] : []
  })
}

const seriesQuery = `
  query ($ids: [Int!]!) {
    Page(perPage: 50) {
      media(id_in: $ids, type: ANIME, isAdult: false) {
        id format status title { english romaji }
        startDate { year month day }
        endDate { year month day }
        relations { edges { relationType node { id type } } }
      }
    }
  }`

function seasonDate(season: number, { year, month, day }: FuzzyDate): SeasonDate[] {
  if (!year || !Number.isInteger(year)) return []
  if (!month) return [{ season, date: String(year), precision: "year" }]
  const ym = `${year}-${String(month).padStart(2, "0")}`
  if (!day) return [{ season, date: ym, precision: "month" }]
  return [{ season, date: `${ym}-${String(day).padStart(2, "0")}`, precision: "day" }]
}

function sequels(item: Media) {
  return (item.relations?.edges ?? []).flatMap(edge =>
    edge.relationType === "SEQUEL" && edge.node.type === "ANIME" ? [edge.node.id] : [])
}

function seriesDates(root: number, media: Map<number, Media>): SeasonDate[] {
  const pending = [{ id: root, season: 1 }]
  const seen = new Set<number>()
  const dates: SeasonDate[] = []
  for (const entry of pending) {
    const item = media.get(entry.id)
    if (!item || seen.has(item.id)) continue
    seen.add(item.id)
    let season = entry.season
    if (["TV", "TV_SHORT", "ONA"].includes(item.format ?? "") && item.status !== "CANCELLED") {
      const title = item.title.english || item.title.romaji || ""
      const number = title.match(/\bseason\s+(\d+)|\b(\d+)(?:st|nd|rd|th) season\b/i)
      const continuation = /\b(?:part|cour)\s+[2-9]\b/i.test(title)
      if (number) season = Number(number[1] || number[2])
      else if (continuation) season = Math.max(1, season - 1)
      if (!continuation) dates.push(...seasonDate(season, item.startDate))
      if (item.endDate) {
        dates.push(...seasonDate(season, item.endDate).map(date => ({ ...date, finale: true })))
      }
      season++
    }
    for (const id of sequels(item)) pending.push({ id, season })
  }
  return dates
}

export async function animeUpcoming(roots: number[]): Promise<Map<number, SeasonDate[]>> {
  const media = new Map<number, Media>()
  const pending = new Set(roots)
  const seen = new Set<number>()
  for (let depth = 0; pending.size && depth < 24; depth++) {
    const ids = Array.from(pending)
    pending.clear()
    for (const id of ids) seen.add(id)
    for (let i = 0; i < ids.length; i += 50) {
      for (const item of await mediaPage(seriesQuery, { ids: ids.slice(i, i + 50) })) {
        media.set(item.id, item)
        for (const id of sequels(item)) if (!seen.has(id)) pending.add(id)
      }
    }
  }
  return new Map(roots.map(id => [id, seriesDates(id, media)]))
}
