import { forClient } from "@/lib/shuffle"
import { publicSource } from "@/lib/sources"
import type { AppStore, PlaybackPolicy } from "@/lib/types"

export function publicPolicy({ tmdbKey, ...policy }: PlaybackPolicy) {
  return { ...policy, tmdbKeySet: !!tmdbKey }
}

/**
 * The store as anything outside the server sees it: an API answer or the
 * first render of the panel and remote. Use this, never the raw store:
 * - the play history is left out (only for picking, and large);
 * - saved addon URLs are redacted, since they can hold debrid keys.
 */
export function clientStore<T extends Partial<AppStore>>(store: T) {
  const rest = { ...forClient(store) }
  if (rest.policy) rest.policy = publicPolicy(rest.policy)
  if ("lineups" in rest) delete rest.lineups
  if ("upcomingMatches" in rest) delete rest.upcomingMatches
  const sources = rest.sources
  if (!Array.isArray(sources)) return rest
  return { ...rest, sources: sources.map((row) => publicSource(row)) }
}
