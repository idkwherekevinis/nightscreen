import { forClient } from "@/lib/shuffle"
import { publicSource } from "@/lib/sources"
import type { AppStore } from "@/lib/types"

/**
 * The store as anything outside the server sees it: an API answer or the
 * first render of the panel and remote. Use this, never the raw store:
 * - the play history is left out (only for picking, and large);
 * - saved addon URLs are redacted, since they can hold debrid keys.
 */
export function clientStore<T extends object>(store: T): Omit<T, "history"> {
  const rest = forClient(store)
  const sources = (rest as { sources?: unknown }).sources
  if (!Array.isArray(sources)) return rest
  type Row = NonNullable<AppStore["sources"]>[number]
  return { ...rest, sources: sources.map((row: Row) => publicSource(row)) }
}
