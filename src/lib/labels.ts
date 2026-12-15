import type { MediaKind } from "@/lib/types"

/** "S2E5", or "E5" when the season isn't known. */
export function episodeCode(season: number | undefined, episode: number): string {
  return season == null ? `E${episode}` : `S${season}E${episode}`
}

type Play = { kind?: MediaKind; year?: string }

/** "Film · 1999", or "Film" when the year isn't known. Null for a show. */
function filmLabel(show: Play | null | undefined): string | null {
  if (show?.kind !== "movie") return null
  const year = show.year?.match(/\d{4}/)?.[0]
  return year ? `Film · ${year}` : "Film"
}

/** What a play is called on screen: "S2E5" for an episode, "Film · 1999" for a film. */
export function playLabel(show: Play, ep: { season: number; episode: number }): string {
  return filmLabel(show) ?? episodeCode(ep.season, ep.episode)
}

/** Skip-ahead control while this item is on: "Up next" for a film, "Next episode" for a show. */
export function nextLabel(show: Play | null | undefined): string {
  return filmLabel(show) ? "Up next" : "Next episode"
}
