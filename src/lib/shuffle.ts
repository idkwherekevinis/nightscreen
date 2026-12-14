import type { AppStore, Episode, PlayHistory } from "@/lib/types"

/**
 * Smart shuffle. Plain random picks keep landing on the same few episodes of a
 * short show; this remembers when each episode last played and favours the
 * ones you haven't seen lately.
 */

/** Episodes remembered per show; older entries count as never played. */
export const PLAY_HISTORY_LIMIT = 200
/** An episode never played (or long forgotten) is this likely next to a just-played one. */
export const NEVER_PLAYED_WEIGHT = 100
/** After this many days an episode is as good as new, short of never played. */
const MAX_AGE_DAYS = 60
/** The most recent picks of a show that are kept out of the draw. */
export const RECENT_PICKS_BLOCKED = 10

const DAY_MS = 24 * 60 * 60_000

/**
 * How likely an episode is to be picked: never played gets the most; a played
 * one starts at 1 and gains 1 per day since it was on, up to MAX_AGE_DAYS.
 */
export function episodeWeight(lastPlayedMs: number | undefined, now: number): number {
  if (lastPlayedMs === undefined) return NEVER_PLAYED_WEIGHT
  const days = Math.max(0, now - lastPlayedMs) / DAY_MS
  return 1 + Math.min(MAX_AGE_DAYS, days)
}

/**
 * Pick an episode at random, weighted toward the least recently played.
 * `avoidId` (the episode that was just on) and the show's last few picks are
 * left out while there is anything else to play.
 */
export function pickFreshEpisode(
  episodes: Episode[],
  history: Record<string, number> | undefined,
  opts: { avoidId?: string; now?: number; random?: () => number } = {},
): Episode | null {
  if (episodes.length === 0) return null
  const now = opts.now ?? Date.now()
  const random = opts.random ?? Math.random
  const played = history ?? {}

  const others = episodes.filter((e) => e.id !== opts.avoidId)
  let pool = others.length > 0 ? others : episodes
  // Keep the last few picks out, but never so many that only one is left to
  // choose from (that would make a short show play in a fixed loop).
  const blocked = Math.min(RECENT_PICKS_BLOCKED, Math.floor(pool.length / 2))
  if (blocked > 0) {
    const recent = new Set(
      pool
        .filter((e) => played[e.id] !== undefined)
        .sort((a, b) => played[b.id]! - played[a.id]!)
        .slice(0, blocked)
        .map((e) => e.id),
    )
    const fresh = pool.filter((e) => !recent.has(e.id))
    if (fresh.length > 0) pool = fresh
  }

  const weights = pool.map((e) => episodeWeight(played[e.id], now))
  const total = weights.reduce((sum, w) => sum + w, 0)
  let roll = random() * total
  for (let i = 0; i < pool.length; i++) {
    roll -= weights[i]!
    if (roll < 0) return pool[i]!
  }
  return pool[pool.length - 1]!
}

/**
 * Remember that an episode started playing. Returns when it last played
 * before this (null: never), so a skip can put that back.
 */
export function recordPlay(
  store: Pick<AppStore, "history">,
  showId: string,
  episodeId: string,
  now = Date.now(),
): number | null {
  const history: PlayHistory = (store.history ??= {})
  const show = { ...(history[showId] ?? {}) }
  const before = show[episodeId] ?? null
  show[episodeId] = now
  history[showId] = trimHistory(show)
  return before
}

/** Undo recordPlay: the episode counts as played when it was before (or never). */
export function unrecordPlay(
  store: Pick<AppStore, "history">,
  showId: string,
  episodeId: string,
  before: number | null,
) {
  const show = store.history?.[showId]
  if (!show) return
  if (before === null) delete show[episodeId]
  else show[episodeId] = before
}

function trimHistory(show: Record<string, number>): Record<string, number> {
  const entries = Object.entries(show)
  if (entries.length <= PLAY_HISTORY_LIMIT) return show
  return Object.fromEntries(entries.sort((a, b) => b[1] - a[1]).slice(0, PLAY_HISTORY_LIMIT))
}

/** Forget the history of shows that are no longer on the shelf. */
export function pruneHistory(store: Pick<AppStore, "history" | "shows">) {
  if (!store.history) return
  const ids = new Set(store.shows.map((s) => s.id))
  for (const id of Object.keys(store.history)) if (!ids.has(id)) delete store.history[id]
}

/**
 * The store without the play history, which is only for picking (sending it
 * with every status poll would make the panel slow). Answers to the client
 * go through clientStore (client-store.ts), which also redacts addon URLs.
 */
export function forClient<T extends object>(store: T): Omit<T, "history"> {
  if (!("history" in store)) return store
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { history, ...rest } = store as T & { history?: unknown }
  return rest
}
