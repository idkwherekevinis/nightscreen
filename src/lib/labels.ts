import type { MediaKind } from "@/lib/types"

/** "S2E5", or "E5" when the season isn't known. */
export function episodeCode(season: number | undefined, episode: number): string {
  return season == null ? `E${episode}` : `S${season}E${episode}`
}

/** What a play is called on screen: "S2E5" for an episode, "Film · 1999" for a film. */
export function playLabel(
  show: { kind?: MediaKind; year?: string },
  ep: { season: number; episode: number },
): string {
  if (show.kind !== "movie") return episodeCode(ep.season, ep.episode)
  const year = show.year?.match(/\d{4}/)?.[0]
  return year ? `Film · ${year}` : "Film"
}
