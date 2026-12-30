import { randomUUID } from "node:crypto"
import { activeChannelKey, channelPolicy, showsInChannel } from "@/lib/channels"
import type { Lineup, LineupConflict, LineupEntry } from "@/lib/lineup-contract"
import { chooseEpisode, playableFor } from "@/lib/orchestrator"
import { effectiveBinge, episodeAllowed, episodeMinutes } from "@/lib/show-settings"
import { readStore, updateStore } from "@/lib/store"
import type { AllowlistedShow, AppStore, Episode, NowPlaying } from "@/lib/types"

const MINUTE = 60_000

export type BatchRequest =
  | Pick<LineupEntry, "showId" | "source" | "id" | "episodeIds">
  | { showId: string; source: "channel" | "shelf"; id?: never }

export type LineupEdit = { revision: number; entries: BatchRequest[] }

export class InvalidLineup extends Error {}
export class MissingChannel extends Error {}

function batch(
  show: AllowlistedShow,
  episodes: Episode[],
  buffer: number,
  source: LineupEntry["source"],
  id: string = randomUUID(),
): LineupEntry {
  const film = show.kind === "movie"
  return {
    id,
    showId: show.id,
    episodeIds: episodes.map((e) => e.id),
    kind: show.kind ?? "series",
    season: film ? null : episodes[0].season,
    startEpisode: film ? null : episodes[0].episode,
    endEpisode: film ? null : episodes[episodes.length - 1].episode,
    episodeNumbers: film ? [] : episodes.map((e) => e.episode),
    durationMinutes: episodes.reduce((sum, e) => sum + episodeMinutes(show, e) + buffer, 0),
    source,
    status: "queued",
  }
}

function pickBatch(
  store: AppStore,
  show: AllowlistedShow,
  episodes: Episode[],
  pending: LineupEntry[],
  source: LineupEntry["source"],
  current?: Episode,
) {
  const used = new Set(pending.filter((row) => row.showId === show.id).flatMap((row) => row.episodeIds))
  if (current) used.add(current.id)
  const available = episodes.filter((e) => !used.has(e.id))
  const count = current ? 1 + store.runtime.bingeRemaining
    : show.kind === "movie" ? 1 : effectiveBinge(show, store.policy)
  const selected: Episode[] = current ? [current] : []
  const progress = { ...store.progress }
  for (const id of used) progress[show.id] = id
  while (available.length && selected.length < count) {
    const next = chooseEpisode({ ...store, progress }, show, available)
    if (!next) break
    selected.push(next)
    progress[show.id] = next.id
    available.splice(available.indexOf(next), 1)
  }
  return selected.length ? batch(show, selected, store.policy.advanceBufferMinutes, source) : null
}

function playingTimes(row: LineupEntry, np: NowPlaying, show: AllowlistedShow, episodes: Episode[], buffer: number) {
  const index = row.episodeIds.indexOf(np.episodeId)
  const durations = row.episodeIds.map((id) => episodeMinutes(show, episodes.find((e) => e.id === id)) + buffer)
  const before = durations.slice(0, index).reduce((a, b) => a + b, 0)
  const after = durations.slice(index + 1).reduce((a, b) => a + b, 0)
  return {
    start: Date.parse(np.startedAt) - (np.resumedFromSec ?? 0) * 1000 - before * MINUTE,
    end: Date.parse(np.advanceAt) + after * MINUTE,
  }
}

function channelContext(store: AppStore, channelId: string | null) {
  const channel = store.channels?.find((c) => c.id === channelId) ?? null
  if (channelId !== null && !channel) throw new MissingChannel()
  const policy = channelPolicy(store.policy, channel)
  const view = { ...store, policy }
  const enabled = store.shows.filter((s) => s.enabled)
  const members = showsInChannel(enabled, channel)
  function eligible(row: BatchRequest) {
    const show = (row.source === "shelf" ? enabled : members).find((s) => s.id === row.showId)
    if (!show || !row.id) return show
    for (const id of row.episodeIds) {
      const season = Number(id.match(/:(-?\d+):\d+$/)?.[1] ?? 1)
      if (policy.skipSpecials && season <= 0 && show.kind !== "movie") return
      if (!episodeAllowed(show, { id, season })) return
    }
    return show
  }
  const cache = new Map<string, Episode[]>()
  let unavailable = false
  async function episodes(show: AllowlistedShow) {
    const cached = cache.get(show.id)
    if (cached) return cached
    const list = await playableFor(show, policy.skipSpecials, policy).catch(() => {
      unavailable = true
      return []
    })
    cache.set(show.id, list)
    return list
  }
  return { view, members, eligible, episodes, get unavailable() { return unavailable } }
}

type Context = ReturnType<typeof channelContext>

async function applyEdit(ctx: Context, saved: LineupEntry[], edit: LineupEdit, playing?: LineupEntry) {
  if (playing && edit.entries[0]?.id !== playing.id) throw new InvalidLineup("Keep the playing batch first")
  const rows = playing ? [playing] : []
  const requested = edit.entries.slice(rows.length)
  const ids = new Set(requested.map((r) => r.id))
  const kept = saved.filter((r) => ids.has(r.id))
  for (const item of requested) {
    const show = ctx.eligible(item)
    if (!show || (item.id && rows.some((r) => r.id === item.id))) throw new InvalidLineup("Invalid batch")
    if (show.kind === "movie" && rows.some((r) => r.showId === show.id)) throw new InvalidLineup("Duplicate film")
    const row = kept.find((r) => r.id === item.id)
    if (row) {
      if (row.showId !== item.showId || row.source !== item.source) throw new InvalidLineup("Invalid batch")
      rows.push(row)
      continue
    }
    const all = await ctx.episodes(show)
    if (item.id !== undefined) {
      // Undo may bring back an entry no longer in the store.
      const restored = item.episodeIds.map((id) => {
        const episode = all.find((e) => e.id === id)
        if (!episode) throw new InvalidLineup("Unavailable episode")
        return episode
      })
      rows.push(batch(show, restored, ctx.view.policy.advanceBufferMinutes, item.source, item.id))
    } else {
      const inserted = pickBatch(ctx.view, show, all, [...rows, ...kept], item.source)
      if (!inserted) throw new InvalidLineup("No episodes available")
      rows.push(inserted)
    }
  }
  return rows
}

async function plan(store: AppStore, channelId: string | null, previous?: Lineup, edit?: LineupEdit) {
  const ctx = channelContext(store, channelId)
  const { view, eligible, episodes, members } = ctx
  const policy = view.policy
  const buffer = policy.advanceBufferMinutes
  const saved = previous ? [...previous.entries, ...previous.reserve] : []
  const np = store.runtime.running && activeChannelKey(store) === channelId ? store.runtime.nowPlaying : null
  const current = np && store.shows.find((s) => s.id === np.showId)
  let playing = saved.find((row) => row.status === "playing")
  let times: ReturnType<typeof playingTimes> | undefined
  if (np && current) {
    const all = await episodes(current)
    if (!playing) {
      const existing = saved.find((r) => r.showId === current.id && r.episodeIds.includes(np.episodeId))
      const episode = all.find((e) => e.id === np.episodeId) ?? {
        id: np.episodeId, season: np.season, episode: np.episode, name: np.episodeName,
      }
      const adopted = existing ?? pickBatch(view, current, all, saved, "generated", episode)
      if (adopted) playing = { ...adopted, status: "playing" }
    }
    if (playing?.showId === current.id && playing.episodeIds.includes(np.episodeId)) {
      times = playingTimes(playing, np, current, all, buffer)
    }
  }

  const queued = saved.filter((r) => r.id !== playing?.id && eligible(r))
  const rows = edit ? await applyEdit(ctx, queued, edit, playing) : playing ? [playing, ...queued] : queued

  const now = Date.now()
  const horizon = now + policy.lineupHours * 60 * MINUTE
  let cursor = now
  const entries: LineupEntry[] = []
  const visible: LineupEntry[] = []
  function append(row: LineupEntry) {
    const live = row.status === "playing" && times
    const start = live ? live.start : cursor
    cursor = live ? Math.max(now, live.end) : cursor + row.durationMinutes * MINUTE
    entries.push(row)
    visible.push({ ...row, startsAt: new Date(start).toISOString(), endsAt: new Date(cursor).toISOString() })
  }
  for (const row of rows) {
    if (cursor >= horizon) break
    append(row)
  }
  const reserve = rows.slice(entries.length)
  const series = members.filter((s) => s.kind !== "movie")
  const candidates = new Set(series.length ? series : members)
  const recent = new Map(entries.map((r, i) => [r.showId, i]))
  while (cursor < horizon && candidates.size && !ctx.unavailable) {
    const pool = [...candidates].filter((s) => s.id !== entries.at(-1)?.showId)
    if (!pool.length) break
    const unused = pool.filter((s) => !recent.has(s.id))
    const show = unused.length ? unused[Math.floor(Math.random() * unused.length)]
      : pool.reduce((a, b) => (recent.get(a.id) ?? 0) < (recent.get(b.id) ?? 0) ? a : b)
    const row = pickBatch(view, show, await episodes(show), entries, "generated")
    if (!row) {
      candidates.delete(show)
      continue
    }
    recent.set(show.id, entries.length)
    append(row)
  }
  if (edit && ctx.unavailable && cursor < horizon) throw new InvalidLineup("Could not refill the lineup")
  return { entries, reserve, visible }
}

function unchanged(before: LineupEntry[], after: LineupEntry[]) {
  return before.length === after.length && before.every((row, i) => row === after[i])
}

async function reconcile(channelId: string | null, edit?: LineupEdit): Promise<Lineup | LineupConflict> {
  const store = await readStore()
  const previous = store.lineups?.find((l) => l.channelId === channelId)
  const revision = previous?.revision ?? 0
  if (edit && edit.revision !== revision) {
    return { error: "revision_conflict", current: await ensureLineup(channelId) }
  }
  const { entries, reserve, visible } = await plan(store, channelId, previous, edit)
  if (previous && unchanged(previous.entries, entries) && unchanged(previous.reserve, reserve)) {
    return { ...previous, entries: visible }
  }
  const next = { channelId, entries, reserve, revision: revision + 1, updatedAt: new Date().toISOString() }
  let saved = false
  await updateStore((latest) => {
    const lineups = latest.lineups ??= []
    const index = lineups.findIndex((l) => l.channelId === channelId)
    if ((lineups[index]?.revision ?? 0) !== revision || latest.policy.lineupHours !== store.policy.lineupHours) return
    if (channelId !== null && !latest.channels?.some((c) => c.id === channelId)) throw new MissingChannel()
    lineups[index < 0 ? lineups.length : index] = next
    saved = true
  })
  if (!saved) return reconcile(channelId, edit)
  return { ...next, entries: visible }
}

export async function ensureLineup(channelId: string | null): Promise<Lineup> {
  const result = await reconcile(channelId)
  return "current" in result ? result.current : result
}

export function saveLineup(channelId: string | null, edit: LineupEdit) {
  return reconcile(channelId, edit)
}
