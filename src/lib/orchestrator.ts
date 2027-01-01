import { randomUUID } from "crypto"
import { limitToLocalEpisodes } from "@/lib/streams"
import { episodeKey, skippableEpisodes } from "@/lib/jikan"
import type { AnimeIdsHints } from "@/lib/anime-ids"
import {
  activeChannel,
  activeChannelKey,
  channelHasShow,
  channelLabel,
  channelPolicy,
  channelView,
  emptyChannelMessage,
  enabledInChannel,
} from "@/lib/channels"
import { episodesFromMeta, getSeriesMeta } from "@/lib/cinemeta"
import { setPresence } from "@/lib/discord"
import { playLabel } from "@/lib/labels"
import { logEvent } from "@/lib/log"
import { getPlaybackState, getStreamHealth, showText } from "@/lib/mpv-ipc"
import {
  beginTakeover,
  browserPlaybackState,
  browserSessionLive,
  browserStreamHealth,
  cancelTakeover,
  clearBrowserLaunch,
  consumeMpvStopAfterTakeover,
  noteBrowserStartAt,
  playbackHolder,
  playbackTarget,
  setBrowserQuietHook,
  setPlaybackHolder,
  setTakeoverCommitHook,
  takeoverPending,
  type PlaybackTarget,
} from "@/lib/browser-playback"
import {
  isPlayerRunning,
  playTopStream,
  prepareTopStream,
  stopPlayer,
  streamKey,
  streamServerUp,
  type PreparedStream,
} from "@/lib/player"
import { engineOf, markDead, playingEngine, releaseEngines, resetServerBusy } from "@/lib/stream-engines"
import { STREAM_SERVER } from "@/lib/streams"
import {
  effectiveBinge,
  effectiveOrder,
  episodeAllowed,
  episodeMinutes,
  excludeEpisode,
  playableEpisodes,
} from "@/lib/show-settings"
import { pickFreshEpisode, recordPlay, unrecordPlay } from "@/lib/shuffle"
import { readStore, updateStore } from "@/lib/store"
import { buildEpisodeDeepLink, setStayAwake } from "@/lib/stremio"
import {
  DEFAULT_POLICY,
  type AllowlistedShow,
  type AppStore,
  type Episode,
  type LaunchLogEntry,
  type NowPlaying,
  type PlaybackPolicy,
  type ResumePoint,
  type TvRuntime,
} from "@/lib/types"

type PrefetchSlot = {
  /** The channel it was picked for (null: Everything); another channel can't use it. */
  channelId: string | null
  show: AllowlistedShow
  episode: Episode
  prepared: PreparedStream | null
  forceNewShow: boolean
  bingeRemainingAfter: number
  at: number
}

type GlobalOrchestrator = {
  timer: ReturnType<typeof setTimeout> | null
  prefetchTimer: ReturnType<typeof setTimeout> | null
  prefetch: PrefetchSlot | null
  prefetching: boolean
  generation: number
  /** Consecutive play failures — skip ahead instead of freezing. */
  failStreak: number
  /**
   * Automatic advances in a row that couldn't even pick an episode (Cinemeta
   * down, say). Each one retries later, then TV mode stops.
   */
  pickFailStreak?: number
  /** Sleep timer; kept apart from the episode timers, which reset on every hop. */
  sleepTimer?: ReturnType<typeof setTimeout> | null
  /**
   * Set once this server process has set up its timers. A restarted server
   * starts with none, so startup re-arms them (see initOrchestrator).
   */
  restored?: boolean
  /** Checks mpv's position to show "Up next" near the end of the episode. */
  upNextTimer?: ReturnType<typeof setTimeout> | null
  /**
   * The next pick, decided early so "Up next" can name it. Tied to the launch
   * it was announced over; the advance after that launch plays it.
   */
  upNext?: { launchId: string; channelId: string | null; target: Target } | null
  /** Notes mpv's position now and then, so a crash of the streaming server can pick up there. */
  watchTimer?: ReturnType<typeof setTimeout> | null
  /** mpv's position, last time the watch looked, for the launch it belongs to. */
  lastSeen?: { launchId: string; position: number; duration: number | null } | null
  /** Pick-ups after the streaming server died, per episode, so a server that keeps dying can't loop. */
  rescues?: { episodeId: string; count: number } | null
  /** When the watch began on a launch, and the first position it saw there. */
  watchFor?: { launchId: string; at: number; firstPosition?: number } | null
  /** Streams that stalled for an episode, so a stuck episode is left after a couple of tries. */
  stalls?: { episodeId: string; count: number } | null
  /** mpv started waiting for data (paused-for-cache) at this position, for this launch. */
  cacheWait?: { launchId: string; since: number; position: number } | null
  /** Waits so far for a streaming server that keeps timing out (reset once something plays). */
  busyWaits?: number
}

const globalForOrch = globalThis as typeof globalThis & {
  __nightscreenOrch?: GlobalOrchestrator
  __nightscreenEpCache?: Map<string, { at: number; episodes: Episode[] }>
}

function orchState(): GlobalOrchestrator {
  if (!globalForOrch.__nightscreenOrch) {
    globalForOrch.__nightscreenOrch = {
      timer: null,
      prefetchTimer: null,
      prefetch: null,
      prefetching: false,
      generation: 0,
      failStreak: 0,
    }
  }
  return globalForOrch.__nightscreenOrch
}

function epCache(): Map<string, { at: number; episodes: Episode[] }> {
  if (!globalForOrch.__nightscreenEpCache) {
    globalForOrch.__nightscreenEpCache = new Map()
  }
  return globalForOrch.__nightscreenEpCache
}

const EP_CACHE_TTL_MS = 30 * 60_000
/** While mpv is still open past the expected end (paused, slow start), check again this often. */
const PLAYER_RECHECK_MS = 60_000
/** Stop waiting for mpv this long after the expected end, unless it is still in use. */
const MAX_OVERRUN_MS = 90 * 60_000
/** mpv is paused or still playing at that point (a long film): ask again this much later. */
const OVERRUN_EXTEND_MS = 10 * 60_000
/** Waits before trying an automatic advance again when no episode could be picked. */
const ADVANCE_RETRY_DELAYS_MS = [30_000, 2 * 60_000, 5 * 60_000]

const NO_EPISODES_MESSAGE = "None of the shows on your shelf has episodes to play right now."
const STARTING_NOTICE = "Starting stream…"

/** Log a failure from work nobody awaits, instead of leaving it unhandled. */
function logFailure(message: string) {
  return (err: unknown) =>
    logEvent("play", message, { error: err instanceof Error ? err.message : String(err) })
}

function newLaunchId(): string {
  return randomUUID()
}

function clearTimers() {
  const state = orchState()
  if (state.timer) clearTimeout(state.timer)
  if (state.prefetchTimer) clearTimeout(state.prefetchTimer)
  if (state.upNextTimer) clearTimeout(state.upNextTimer)
  if (state.watchTimer) clearTimeout(state.watchTimer)
  state.timer = null
  state.prefetchTimer = null
  state.upNextTimer = null
  state.watchTimer = null
}

/** Forget picks made ahead of time (Start, Stop and giving up start afresh). */
function clearPlannedPicks() {
  const state = orchState()
  state.prefetch = null
  state.upNext = null
}

/**
 * Discord Rich Presence for an episode mpv has opened (only with the Behavior
 * toggle on). discord.ts returns at once and never throws; the guard here
 * keeps it that way whatever happens.
 */
function showPresence(
  np: NowPlaying,
  opts: { startedAtMs: number; runtimeMinutes: number; film: boolean },
): void {
  try {
    setPresence({
      show: np.showName,
      ...(opts.film ? {} : { season: np.season, episode: np.episode }),
      title: np.episodeName,
      startedAt: opts.startedAtMs,
      endsAt: opts.startedAtMs + opts.runtimeMinutes * 60_000,
    })
  } catch (err) {
    logFailure("discord presence failed")(err)
  }
}

/** Nothing plays any more: clear the Discord presence (a no-op when none is up). */
function clearPresence(): void {
  try {
    setPresence(null)
  } catch (err) {
    logFailure("discord presence failed")(err)
  }
}

/**
 * Put up the presence for what is on now, if anything really plays: after
 * the toggle is turned on mid-episode, and after a server restart (the
 * connection to Discord went with the old process). Timing comes from the
 * advance time, which counts from the real start.
 */
export function refreshPresence(store: AppStore): void {
  const np = store.runtime.nowPlaying
  if (!store.policy.discordPresence || store.policy.mockLaunch) return
  if (!store.runtime.running || !np?.playerStarted) return
  const show = store.shows.find((s) => s.id === np.showId)
  const runtimeMinutes = show?.runtimeMinutes ?? 22
  const endsAtMs = Date.parse(np.advanceAt) - store.policy.advanceBufferMinutes * 60_000
  if (!Number.isFinite(endsAtMs)) return
  showPresence(np, {
    startedAtMs: endsAtMs - runtimeMinutes * 60_000,
    runtimeMinutes,
    film: show?.kind === "movie",
  })
}

/**
 * Hints for the anime id lookup from episode lists already loaded: the
 * episode's number counted across seasons, which long runners (absolute
 * numbering) need. Nothing when a season before it is missing or not loaded.
 */
function skipHintsFor(show: AllowlistedShow, episode: Episode, skipSpecials: boolean): AnimeIdsHints | undefined {
  if (show.kind === "movie" || episode.season <= 1) return undefined
  const cached = epCache().get(`${show.imdbId}:${skipSpecials ? 1 : 0}`)
  if (!cached) return undefined
  let before = 0
  for (let season = 1; season < episode.season; season++) {
    const count = cached.episodes.filter((e) => e.season === season).length
    if (count === 0) return undefined
    before += count
  }
  return { absoluteEpisode: before + episode.episode }
}

function pushLaunch(runtime: TvRuntime, entry: LaunchLogEntry) {
  runtime.recentLaunches = [entry, ...runtime.recentLaunches].slice(0, 20)
}

function pickWeightedShow(
  shows: AllowlistedShow[],
  excludeId?: string,
): AllowlistedShow | null {
  const pool = shows.filter((s) => s.enabled && s.id !== excludeId)
  if (pool.length === 0) {
    const fallback = shows.filter((s) => s.enabled)
    if (fallback.length === 0) return null
    return fallback[Math.floor(Math.random() * fallback.length)]!
  }
  const total = pool.reduce((sum, s) => sum + Math.max(1, s.weight), 0)
  let roll = Math.random() * total
  for (const show of pool) {
    roll -= Math.max(1, show.weight)
    if (roll <= 0) return show
  }
  return pool[pool.length - 1] ?? null
}

/** Season and episode from an id such as "tt123:2:5". */
function episodeNumbers(id: string): { season: number; episode: number } | null {
  const match = id.match(/:(-?\d+):(\d+)$/)
  return match ? { season: Number(match[1]), episode: Number(match[2]) } : null
}

function nextContinueEpisode(
  episodes: Episode[],
  lastEpisodeId?: string,
): Episode | null {
  if (episodes.length === 0) return null
  if (!lastEpisodeId) return episodes[0]!
  const idx = episodes.findIndex((e) => e.id === lastEpisodeId)
  if (idx >= 0) return episodes[(idx + 1) % episodes.length]!
  // The saved episode isn't in the list (specials turned off, a catalog
  // change): carry on after it rather than back at episode 1.
  const last = episodeNumbers(lastEpisodeId)
  if (!last) return episodes[0]!
  const after = episodes.find(
    (e) => e.season > last.season || (e.season === last.season && e.episode > last.episode),
  )
  return after ?? episodes[0]!
}

/**
 * The episode to play from this show (`episodes` already filtered by its
 * settings). `avoidId` is the episode that was just on: it is never picked
 * again while the show has any other. Random order is a smart shuffle that
 * favours episodes not played lately (see shuffle.ts).
 */
export function chooseEpisode(
  store: AppStore,
  show: AllowlistedShow,
  episodes: Episode[],
  avoidId?: string,
): Episode | null {
  if (effectiveOrder(show, store.policy) === "random") {
    return pickFreshEpisode(episodes, store.history?.[show.id], { avoidId })
  }
  const next = nextContinueEpisode(episodes, store.progress[show.id])
  if (next && next.id === avoidId && episodes.length > 1) {
    return nextContinueEpisode(episodes, next.id)
  }
  return next
}

/** A film or a one-episode show plays once, then TV mode hops to another show. */
function playsOnce(show: AllowlistedShow, episodes: Episode[]): boolean {
  return show.kind === "movie" || episodes.length <= 1
}

export function clearEpisodeCache() {
  epCache().clear()
}

async function loadEpisodes(show: AllowlistedShow, skipSpecials: boolean): Promise<Episode[]> {
  if (show.kind === "movie") {
    return [
      {
        id: `${show.imdbId}:1:1`,
        season: 1,
        episode: 1,
        name: show.name,
        runtimeMinutes: show.runtimeMinutes,
      },
    ]
  }
  const key = `${show.imdbId}:${skipSpecials ? 1 : 0}`
  const cached = epCache().get(key)
  if (cached && Date.now() - cached.at < EP_CACHE_TTL_MS) {
    return skipSpecials
      ? cached.episodes.filter((e) => e.season > 0)
      : cached.episodes
  }
  const meta = await getSeriesMeta(show.imdbId)
  const episodes = episodesFromMeta(meta, { skipSpecials })
  epCache().set(key, { at: Date.now(), episodes })
  return episodes
}

/** The show's episodes that its own settings (seasons, never-pick list) let play. */
export async function playableFor(
  show: AllowlistedShow,
  skipSpecials: boolean,
  policy?: Pick<PlaybackPolicy, "skipFiller" | "skipRecaps">,
): Promise<Episode[]> {
  // With a folder source and "only local episodes" on (or no addon on), only
  // pick what's on disk; otherwise this returns the list unchanged.
  const episodes = await limitToLocalEpisodes(show, playableEpisodes(show, await loadEpisodes(show, skipSpecials)))
  return dropFillerAndRecaps(show, episodes, skipSpecials, policy)
}

/**
 * Leave out episodes MyAnimeList marks as filler or recap, when the policy asks.
 * Never leaves a show with nothing: if every episode would go, or the lookup
 * fails (it never throws and gives up after a few seconds), the list stays.
 */
async function dropFillerAndRecaps(
  show: AllowlistedShow,
  episodes: Episode[],
  skipSpecials: boolean,
  policy?: Pick<PlaybackPolicy, "skipFiller" | "skipRecaps">,
): Promise<Episode[]> {
  const filler = !!policy?.skipFiller
  const recap = !!policy?.skipRecaps
  if ((!filler && !recap) || show.kind === "movie" || episodes.length < 2) return episodes
  // Count each season once, so long runners don't cost seasons × episodes per episode.
  const all = epCache().get(`${show.imdbId}:${skipSpecials ? 1 : 0}`)?.episodes ?? []
  const perSeason = new Map<number, number>()
  for (const e of all) perSeason.set(e.season, (perSeason.get(e.season) ?? 0) + 1)
  const before = new Map<number, number | undefined>()
  let running: number | undefined = 0
  const maxSeason = Math.max(0, ...episodes.map((e) => e.season))
  for (let season = 1; season <= maxSeason; season++) {
    before.set(season, running)
    const count = perSeason.get(season) ?? 0
    running = running === undefined || count === 0 ? undefined : running + count
  }
  const refs = episodes
    .filter((e) => e.season > 0)
    .map((e) => {
      const offset = e.season > 1 ? before.get(e.season) : undefined
      return {
        season: e.season,
        episode: e.episode,
        absoluteEpisode: offset === undefined ? undefined : offset + e.episode,
      }
    })
  const skip = await skippableEpisodes(show.imdbId, refs, { filler, recap }).catch(() => new Set<string>())
  if (skip.size === 0) return episodes
  const kept = episodes.filter((e) => !skip.has(episodeKey(e.season, e.episode)))
  return kept.length > 0 ? kept : episodes
}

/**
 * Fallback advance. The main signal is mpv exiting at the end of the file
 * (scripts/mpv-play.sh posts "ended"). This timer only matters when that
 * signal never arrives, so it waits while mpv is still open (a pause or a
 * slow start must not cut the episode off). After MAX_OVERRUN_MS it looks
 * closer: a paused mpv, or one whose position still moves (a film longer than
 * Cinemeta said), gets more time; only one that is gone or stuck is left.
 */
function scheduleAdvance(advanceAtIso: string, gen: number, mock: boolean) {
  const state = orchState()
  if (state.timer) clearTimeout(state.timer)
  const deadline = new Date(advanceAtIso).getTime()
  let giveUpAt = deadline + MAX_OVERRUN_MS
  let lastPosition: number | null = null

  const later = (ms: number) => {
    state.timer = setTimeout(() => void check().catch(logFailure("advance check failed")), ms)
  }

  const check = async () => {
    if (!isCurrentGeneration(gen)) return
    if (!mock && (await playerOpen())) {
      const playback = await readPlayback()
      if (!isCurrentGeneration(gen)) return
      const position = playback?.position ?? null
      if (Date.now() < giveUpAt) {
        lastPosition = position
        later(PLAYER_RECHECK_MS)
        return
      }
      const moving = position !== null && position !== lastPosition
      if (playback && (playback.paused || moving)) {
        logEvent("play", "player still in use past the expected end; waiting longer", {
          paused: playback.paused,
          position,
        })
        giveUpAt = Date.now() + OVERRUN_EXTEND_MS
        lastPosition = position
        later(PLAYER_RECHECK_MS)
        return
      }
    }
    await advance("auto")
  }

  const delay = Math.max(15_000, deadline - Date.now() + 5_000)
  later(delay)
}

/** Show "Up next" this long before the episode ends. */
const UP_NEXT_LEAD_SEC = 60
/** How long the message stays on screen. */
const UP_NEXT_SHOW_MS = 6_000
/** First look at mpv this long before the expected end: Cinemeta runtimes are rough. */
const UP_NEXT_FIRST_LOOK_SEC = 5 * 60
/** ...but never later than this after the episode starts: some files are much shorter. */
const UP_NEXT_FIRST_LOOK_MAX_MS = 10 * 60_000
/** In the last seconds (too late to show it), look again this often in case of a seek back. */
const UP_NEXT_END_RECHECK_MS = 15_000
/** Look again at most this far apart, so a seek or a pause is noticed. */
const UP_NEXT_RECHECK_MAX_MS = 2 * 60_000
const UP_NEXT_RECHECK_MIN_MS = 5_000
/** mpv not answering yet (still opening the stream): try again this much later. */
const UP_NEXT_NO_PLAYER_MS = 60_000

/** How often the watch notes mpv's position. */
const WATCH_EVERY_MS = 20_000
/** A pick-up needs at least this much of the episode left; less, and it just moves on. */
const RESCUE_MIN_LEFT_SEC = 90
/** Start this far before the last position seen, so nothing is missed. */
const RESCUE_REWIND_SEC = 10
/** Pick-ups per episode before giving up on it. */
const RESCUE_MAX = 2

/**
 * Note mpv's position every WATCH_EVERY_MS while an episode plays, so that if
 * Stremio's streaming server dies mid-episode (mpv then ends or fails early),
 * the episode can start again from about where it was.
 */
function scheduleWatch(store: AppStore, gen: number) {
  const np = store.runtime.nowPlaying
  if (store.policy.mockLaunch || !np?.launchId) return
  const state = orchState()
  if (state.watchTimer) clearTimeout(state.watchTimer)
  const launchId = np.launchId
  if (state.watchFor?.launchId !== launchId) state.watchFor = { launchId, at: Date.now() }
  const look = async () => {
    state.watchTimer = null
    if (!isCurrentGeneration(gen)) return
    const playback = await readPlayback()
    if (!isCurrentGeneration(gen)) return
    const health = playback ? await readHealth() : null
    if (!isCurrentGeneration(gen)) return
    const watch = state.watchFor
    if (playback?.position != null && playback.position > 0) {
      state.lastSeen = { launchId, position: playback.position, duration: playback.duration ?? null }
      if (watch?.launchId === launchId) {
        watch.firstPosition ??= playback.position
        // A minute of real playback: the run of failed episodes is over, so
        // a later bad patch starts counting from zero again.
        if (playback.position - watch.firstPosition >= PLAYED_RESETS_SKIPS_SEC && state.failStreak > 0) {
          state.failStreak = 0
        }
      }
    }
    // mpv is open but has never shown a position for this launch: no picture
    // has come, so the stream is stuck (a torrent with no peers, say).
    if (
      playback &&
      watch?.launchId === launchId &&
      state.lastSeen?.launchId !== launchId &&
      Date.now() - watch.at >= STALL_AFTER_MS
    ) {
      await handleStall(gen, launchId, { path: health?.path ?? null })
      return
    }
    // mpv played for a while, then ran out of data and has been waiting at
    // the same spot since (the torrent stopped sending). The viewer didn't
    // pause it, so nothing else would ever move TV mode on.
    if (playback && !playback.paused && playback.position != null && health?.pausedForCache) {
      const wait = state.cacheWait
      if (wait?.launchId !== launchId || Math.abs(wait.position - playback.position) > CACHE_STALL_SLACK_SEC) {
        state.cacheWait = { launchId, since: Date.now(), position: playback.position }
      } else if (Date.now() - wait.since >= CACHE_STALL_AFTER_MS) {
        state.cacheWait = null
        await handleStall(gen, launchId, { at: playback.position, path: health.path })
        return
      }
    } else if (state.cacheWait?.launchId === launchId) {
      state.cacheWait = null
    }
    state.watchTimer = setTimeout(() => void look().catch(logFailure("watch failed")), WATCH_EVERY_MS)
  }
  state.watchTimer = setTimeout(() => void look().catch(logFailure("watch failed")), WATCH_EVERY_MS)
}

/** This much of an episode played resets the count of skips in a row. */
const PLAYED_RESETS_SKIPS_SEC = 60

/** No picture this long after mpv opened the stream: it's stuck (a torrent with no peers, say). */
const STALL_AFTER_MS = 90_000
/** Other streams tried for one episode after stalls, before moving on to another episode. */
const STALL_RETRIES = 2
/** mpv waiting for data at one spot this long, mid-episode, means the stream has stopped. */
const CACHE_STALL_AFTER_MS = 2 * 60_000
/** Position changes smaller than this while starved don't count as playing. */
const CACHE_STALL_SLACK_SEC = 0.5

/**
 * The stream never started (no `at`), or stopped sending data partway in
 * (`at`: where mpv froze). Keep its torrent out of future picks (a pack
 * holding the whole series would otherwise come back on Next), then try the
 * episode's next stream from where it was, or move on after STALL_RETRIES.
 * `path` is what mpv says it opened: it names the torrent even when this
 * server has lost track of it (it was restarted since the launch, say).
 */
async function handleStall(gen: number, launchId: string, opts: { at?: number; path?: string | null } = {}) {
  const store = await readStore()
  const np = store.runtime.nowPlaying
  if (!store.runtime.running || !np || np.launchId !== launchId || !isCurrentGeneration(gen)) return
  const state = orchState()
  const hash = playingEngine() ?? (opts.path ? engineOf(STREAM_SERVER, opts.path) : null)
  if (hash) markDead(hash)
  const tries = state.stalls?.episodeId === np.episodeId ? state.stalls.count : 0
  state.stalls = { episodeId: np.episodeId, count: tries + 1 }
  const what = `${np.showName} ${np.label}`
  const midway = opts.at != null
  logEvent("play", midway ? "stream stopped mid-episode" : "stream stalled", {
    episode: what,
    torrent: !!hash,
    attempt: tries + 1,
    ...(midway ? { at: Math.floor(opts.at!) } : {}),
  })
  // Partway in, another try is worth it even for a plain URL: the viewer
  // would lose the rest of the episode otherwise.
  if ((hash || midway) && tries < STALL_RETRIES) {
    await replayCurrent(
      midway
        ? {
            startAtSec: Math.max(0, Math.floor(opts.at!) - RESCUE_REWIND_SEC),
            notice: hash
              ? `The stream for ${what} stopped sending data, so I'm picking up where it froze on another one`
              : `The stream for ${what} stopped sending data, so I opened it again where it froze`,
          }
        : { notice: `The stream for ${what} never started, so I'm trying another one` },
    )
    return
  }
  await updateStore((s) => {
    s.runtime.notice = `No working stream for ${what}, so I moved on`
  })
  await advance("next", { requireRunning: true })
}

/**
 * mpv stopped early because Stremio's streaming server died (it ran out of
 * memory, say)? Then start the server again and pick up the same episode
 * where it was, instead of skipping on. True when it did that.
 */
async function rescueFromServerCrash(store: AppStore, launchId?: string): Promise<boolean> {
  const np = store.runtime.nowPlaying
  const state = orchState()
  const seen = state.lastSeen
  if (!store.runtime.running || store.policy.mockLaunch || !np?.launchId || !seen) return false
  if (seen.launchId !== np.launchId || (launchId && launchId !== np.launchId)) return false
  if (seen.duration != null && seen.duration - seen.position < RESCUE_MIN_LEFT_SEC) return false
  const tries = state.rescues?.episodeId === np.episodeId ? state.rescues.count : 0
  if (tries >= RESCUE_MAX) return false
  if (await streamServerUp()) return false
  state.rescues = { episodeId: np.episodeId, count: tries + 1 }
  const at = Math.max(0, Math.floor(seen.position) - RESCUE_REWIND_SEC)
  logEvent("play", "streaming server stopped mid-episode; picking up again", {
    show: np.showName,
    episode: np.label,
    at,
    attempt: tries + 1,
  })
  await replayCurrent({
    startAtSec: at,
    notice: "Stremio's streaming server stopped, so I started it again and picked up where you were",
  })
  return true
}

/**
 * Near the end of the episode, put "Up next: …" on mpv's screen. The first
 * look is a few minutes before the end the runtime suggests; from then on
 * mpv's own position and length decide, so a pause, a seek or a runtime that
 * Cinemeta got wrong still gets the message about a minute before the end.
 */
function scheduleUpNext(store: AppStore, gen: number) {
  const np = store.runtime.nowPlaying
  if (!store.policy.upNext || store.policy.mockLaunch || !np?.launchId) return
  const state = orchState()
  if (state.upNextTimer) clearTimeout(state.upNextTimer)
  const launchId = np.launchId

  const later = (ms: number) => {
    state.upNextTimer = setTimeout(() => void check().catch(logFailure("up next failed")), ms)
  }
  const check = async () => {
    state.upNextTimer = null
    if (!isCurrentGeneration(gen)) return
    const playback = await readPlayback()
    if (!isCurrentGeneration(gen)) return
    const left = secondsLeft(playback)
    if (left === null) return later(UP_NEXT_NO_PLAYER_MS)
    // Too close to the end to be any use now, but a seek back may still
    // leave time for it: keep looking while this launch plays.
    if (left < 10) return later(UP_NEXT_END_RECHECK_MS)
    if (playback!.paused || left > UP_NEXT_LEAD_SEC + 10) {
      const wait = (left - UP_NEXT_LEAD_SEC) * 1000
      return later(Math.min(UP_NEXT_RECHECK_MAX_MS, Math.max(UP_NEXT_RECHECK_MIN_MS, wait)))
    }
    await announceUpNext(gen, launchId)
  }

  const bufferMs = store.policy.advanceBufferMinutes * 60_000
  const endsInMs = Date.parse(np.advanceAt) - bufferMs - Date.now()
  // No later than UP_NEXT_FIRST_LOOK_MAX_MS in, so a file much shorter than
  // Cinemeta's runtime still gets the message; from then on mpv's own length decides.
  const firstLook = Math.min(endsInMs - UP_NEXT_FIRST_LOOK_SEC * 1000, UP_NEXT_FIRST_LOOK_MAX_MS)
  later(Math.max(10_000, Number.isFinite(firstLook) ? firstLook : UP_NEXT_FIRST_LOOK_MAX_MS))
}

function secondsLeft(playback: Awaited<ReturnType<typeof getPlaybackState>>): number | null {
  if (playback?.position == null || playback.duration == null || playback.duration <= 0) return null
  return playback.duration - playback.position
}

function upNextText(target: Target): string {
  const { show, episode } = target
  if (show.kind === "movie") return `Up next: ${show.name}`
  return `Up next: ${show.name} · ${playLabel(show, episode)}`
}

async function announceUpNext(gen: number, launchId: string) {
  const target = await planNextPick(gen, launchId)
  if (!target || !isCurrentGeneration(gen)) return
  if (playbackTarget() !== "browser") await showText(upNextText(target), UP_NEXT_SHOW_MS)
  logEvent("play", "up next", { show: target.show.name, episode: target.episode.id })
}

/**
 * Decide the next episode now, so the message names what will really play:
 * the prepared show hop when the binge is over, else a normal pick. The
 * advance after this launch takes it (see takeAnnouncedPick).
 */
async function planNextPick(gen: number, launchId: string): Promise<Target | null> {
  const state = orchState()
  if (state.upNext?.launchId === launchId) return state.upNext.target
  const shelf = await readStore()
  const store = channelView(shelf)
  if (!store.runtime.running || store.runtime.nowPlaying?.launchId !== launchId) return null
  // Turned off in Behavior since this episode started.
  if (!store.policy.upNext) return null
  // The sleep timer ends TV mode around here: nothing is up next.
  const sleepAt = store.runtime.sleep?.at ? Date.parse(store.runtime.sleep.at) : Infinity
  if (store.runtime.sleep?.afterEpisode || sleepAt <= Date.now() + (UP_NEXT_LEAD_SEC + 30) * 1000) {
    return null
  }
  const target =
    (await lineupTarget(shelf)) ??
    (store.runtime.bingeRemaining <= 0 ? warmTarget(store) : null) ??
    (await pickNextTarget(store).catch(() => null))
  if (!target || !isCurrentGeneration(gen)) return null
  // A channel switch while this was picked: its replan announces the new pick.
  const channelId = activeChannelKey(store)
  if (activeChannelKey(await readStore()) !== channelId) return null
  state.upNext = { launchId, channelId, target }
  return target
}

function advanceAtFrom(startMs: number, runtimeMinutes: number, bufferMinutes: number): string {
  return new Date(startMs + (runtimeMinutes + bufferMinutes) * 60_000).toISOString()
}

type Target = {
  show: AllowlistedShow
  episode: Episode
  bingeRemainingAfter: number
  forceNewShow: boolean
}

function activeLineup(store: AppStore) {
  const id = activeChannelKey(store)
  return store.lineups?.find((lineup) => lineup.channelId === id)
}

async function lineupTarget(store: AppStore, forceNewShow = false, resume?: ResumePoint) {
  const lineup = activeLineup(store)
  if (!lineup) return null
  const channel = activeChannel(store)
  const { runtime } = store
  const policy = channelPolicy(store.policy, channel)
  for (const row of [...lineup.entries, ...lineup.reserve]) {
    const playing = row.status === "playing"
    if (playing && forceNewShow) continue
    const show = store.shows.find((s) => s.id === row.showId && s.enabled)
    if (!show || (channel && row.source !== "shelf" && !channelHasShow(channel, show))) continue
    const current = playing ? runtime.nowPlaying?.episodeId : resume?.episodeId
    const index = current ? row.episodeIds.indexOf(current) : -1
    const offset = index < 0 ? 0 : index + Number(playing)
    if (offset >= row.episodeIds.length) continue
    const episodes = await playableFor(show, policy.skipSpecials, policy)
    for (let i = offset; i < row.episodeIds.length; i++) {
      const episode = episodes.find((ep) => ep.id === row.episodeIds[i])
      if (episode) return {
        show, episode, batchId: row.id,
        bingeRemainingAfter: row.episodeIds.length - i - 1,
        forceNewShow: !playing,
      }
    }
  }
  return null
}

function releaseBatch(store: AppStore) {
  const lineup = activeLineup(store)
  const first = lineup?.entries[0]
  if (!lineup || first?.status !== "playing") return
  first.status = "queued"
  lineup.revision++
  lineup.updatedAt = new Date().toISOString()
}

/**
 * What to play next. Throws with the real reason when nothing can be picked:
 * no show turned on, no episodes anywhere, or Cinemeta failing. `store` is
 * the active channel's view (channelView): only its shows, its settings.
 */
async function pickNextTarget(
  store: AppStore,
  opts?: { forceNewShow?: boolean },
): Promise<Target> {
  const enabled = store.shows.filter((s) => s.enabled)
  if (enabled.length === 0) throw new Error(emptyChannelMessage(activeChannel(store)))

  const current = store.runtime.nowPlaying
  const skipSpecials = store.policy.skipSpecials

  // Stay with the show while the binge lasts, if it has another episode.
  const currentShow = current ? enabled.find((s) => s.id === current.showId) : undefined
  if (!opts?.forceNewShow && currentShow && store.runtime.bingeRemaining > 0 && currentShow.kind !== "movie") {
    const episodes = await playableFor(currentShow, skipSpecials, store.policy).catch(() => [])
    if (!playsOnce(currentShow, episodes)) {
      const episode = chooseEpisode(store, currentShow, episodes, current?.episodeId)
      if (episode) {
        return {
          show: currentShow,
          episode,
          bingeRemainingAfter: store.runtime.bingeRemaining - 1,
          forceNewShow: false,
        }
      }
    }
  }

  // Hop. A show with no episodes (or whose episodes can't be loaded) is
  // passed over for another one rather than stopping TV mode.
  const tried = new Set<string>()
  let loadError: unknown = null
  while (tried.size < enabled.length) {
    const show = pickWeightedShow(
      enabled.filter((s) => !tried.has(s.id)),
      current?.showId,
    )
    if (!show) break
    tried.add(show.id)
    let episodes: Episode[]
    try {
      episodes = await playableFor(show, skipSpecials, store.policy)
    } catch (err) {
      loadError = err
      logFailure(`episodes failed to load for ${show.name}`)(err)
      continue
    }
    const episode = chooseEpisode(store, show, episodes, current?.episodeId)
    if (!episode) continue
    const binge = playsOnce(show, episodes) ? 1 : effectiveBinge(show, store.policy)
    return { show, episode, bingeRemainingAfter: binge - 1, forceNewShow: true }
  }
  if (loadError) throw loadError
  const channel = activeChannel(store)
  throw new Error(channel ? `None of the shows in “${channel.name}” has episodes to play right now.` : NO_EPISODES_MESSAGE)
}

/** Warm the next *show* hop (Torrentio + create) while the current anime plays. */
function scheduleShowPrefetch(currentShowId: string) {
  const state = orchState()
  if (state.prefetchTimer) clearTimeout(state.prefetchTimer)
  // Start warming a few seconds in — don't compete with the current create.
  state.prefetchTimer = setTimeout(() => {
    void warmNextShow(currentShowId).catch(logFailure("prefetch failed"))
  }, 8_000)
}

async function warmNextShow(currentShowId: string) {
  const state = orchState()
  if (state.prefetching) return
  state.prefetching = true
  const gen = state.generation
  try {
    const shelf = await readStore()
    const store = channelView(shelf)
    if (!store.runtime.running || store.runtime.nowPlaying?.showId !== currentShowId) {
      return
    }
    // Always prefetch as a show hop so the expensive path is warm.
    const target = await lineupTarget(shelf, true) ??
      await pickNextTarget(store, { forceNewShow: true }).catch(() => null)
    if (!target || gen !== state.generation) return

    let prepared: PreparedStream | null = null
    try {
      prepared = await prepareTopStream(
        target.show.imdbId,
        target.episode.season,
        target.episode.episode,
        target.show.kind ?? "series",
      )
    } catch (err) {
      logEvent("play", "prefetch failed", {
        show: target.show.name,
        error: err instanceof Error ? err.message : String(err),
      })
      prepared = null
    }
    if (gen !== state.generation) return

    state.prefetch = {
      channelId: activeChannelKey(store),
      show: target.show,
      episode: target.episode,
      prepared,
      forceNewShow: true,
      bingeRemainingAfter: target.bingeRemainingAfter,
      at: Date.now(),
    }
  } finally {
    state.prefetching = false
  }
}

function takePrefetchFor(
  store: AppStore,
  showId: string,
  episodeId: string,
): PrefetchSlot | null {
  const state = orchState()
  const slot = state.prefetch
  if (!slot) return null
  if (slot.channelId !== activeChannelKey(store)) return null
  if (slot.show.id !== showId || slot.episode.id !== episodeId) return null
  if (Date.now() - slot.at > 50 * 60_000) return null
  state.prefetch = null
  return slot
}

/**
 * True while `gen` is still the latest play request. Start, Stop, Next, New show
 * and Replay each bump the generation, so a stream that was still resolving when
 * one of them happened must not start mpv or schedule anything afterwards.
 */
function isCurrentGeneration(gen: number): boolean {
  return orchState().generation === gen
}

async function playerOpen(): Promise<boolean> {
  if (playbackTarget() === "browser") return browserSessionLive()
  return isPlayerRunning()
}

async function readPlayback() {
  if (playbackTarget() === "browser") return browserPlaybackState()
  return getPlaybackState().catch(() => null)
}

async function readHealth() {
  if (playbackTarget() === "browser") return browserStreamHealth()
  return getStreamHealth().catch(() => null)
}

/**
 * Turn TV mode off properly after too many failures in a row, or the laptop
 * would be kept awake all night with nothing on screen.
 */
function giveUp(detail: string) {
  const state = orchState()
  clearTimers()
  clearSleepTimer()
  clearPlannedPicks()
  state.generation += 1
  clearPresence()
  void setStayAwake(false).catch(logFailure("releasing stay-awake failed"))
  void stopPlayer().catch(logFailure("stopping the player failed"))
  clearBrowserLaunch()
  void updateStore((store) => {
    store.runtime.lastError = detail
    store.runtime.running = false
    store.runtime.notice = undefined
    delete store.runtime.sleep
  }).catch(logFailure("saving the stop failed"))
}

function scheduleSkipAfterFailure(detail: string, gen: number) {
  if (!isCurrentGeneration(gen)) {
    logEvent("play", "skip dropped (superseded)", { detail })
    return
  }
  logEvent("play", "skip", { detail })
  const state = orchState()
  state.failStreak += 1
  if (state.failStreak > 8) {
    giveUp(`${detail} (gave up after ${state.failStreak} skips)`)
    return
  }
  void updateStore((store) => {
    store.runtime.lastError = `${detail} — skipping…`
    if (store.runtime.notice?.startsWith(STARTING_NOTICE)) store.runtime.notice = undefined
  }).catch(logFailure("saving the skip failed"))
  // Prefer hopping show after a dead special / empty catalog hit.
  const reason = episodeLooksLikeSpecial(detail) || state.failStreak >= 2 ? "skip-show" : "next"
  setTimeout(() => {
    // Stop or a manual Next may have landed during the delay.
    if (!isCurrentGeneration(gen)) return
    void advance(reason, { requireRunning: true }).catch(logFailure("skip failed"))
  }, 400)
}

/** Waits before trying the same episode again while the streaming server keeps timing out. */
const SERVER_BUSY_WAITS_MS = [60_000, 3 * 60_000, 5 * 60_000, 10 * 60_000]

/**
 * Every torrent tried for this episode timed out at the streaming server.
 * After hours of TV mode the server can be slow for a while (it holds
 * gigabytes), and skipping on would only fail the same way for every show
 * on the shelf. So free what Nightscreen has open there, wait, and try the
 * same episode again; stop TV mode only if it is still stuck after the waits.
 */
function waitForBusyServer(detail: string, gen: number) {
  if (!isCurrentGeneration(gen)) return
  const state = orchState()
  const tries = state.busyWaits ?? 0
  const wait = SERVER_BUSY_WAITS_MS[tries]
  if (wait === undefined) {
    const total = SERVER_BUSY_WAITS_MS.reduce((sum, ms) => sum + ms, 0)
    giveUp(`${detail}. I stopped TV mode after waiting ${formatWait(total)}; restarting Stremio usually helps`)
    return
  }
  state.busyWaits = tries + 1
  logEvent("play", "streaming server busy; waiting before trying again", { waitMs: wait, attempt: tries + 1 })
  // Give the server room: everything Nightscreen opened there can go.
  void releaseEngines(STREAM_SERVER)
  void updateStore((store) => {
    store.runtime.lastError = undefined
    store.runtime.notice = `${detail}, so I'll try this episode again in ${formatWait(wait)}`
  }).catch(logFailure("saving the wait failed"))
  if (state.timer) clearTimeout(state.timer)
  state.timer = setTimeout(() => {
    state.timer = null
    if (!isCurrentGeneration(gen)) return
    resetServerBusy()
    void replayCurrent({ notice: STARTING_NOTICE }).catch(logFailure("trying the episode again failed"))
  }, wait)
}

function formatWait(ms: number): string {
  return ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`
}

/**
 * An automatic advance couldn't pick an episode (Cinemeta down or slow, say).
 * The old episode is over and its timer gone, so try again after a growing
 * wait, then stop TV mode instead of sitting on an empty screen all night.
 */
function retryAdvanceLater(
  message: string,
  reason: AdvanceReason,
  gen: number,
): Promise<AppStore> {
  const state = orchState()
  const tries = state.pickFailStreak ?? 0
  const wait = ADVANCE_RETRY_DELAYS_MS[tries]
  state.pickFailStreak = tries + 1
  if (wait === undefined) {
    giveUp(`${message} (gave up after ${tries} retries)`)
    return readStore()
  }
  logEvent("play", "advance failed; retrying", { message, waitMs: wait })
  if (state.timer) clearTimeout(state.timer)
  state.timer = setTimeout(() => {
    state.timer = null
    if (!isCurrentGeneration(gen)) return
    void advance(reason, { requireRunning: true }).catch(logFailure("advance retry failed"))
  }, wait)
  return updateStore((store) => {
    store.runtime.lastError = `${message} — trying again in ${formatWait(wait)}…`
  })
}

function episodeLooksLikeSpecial(detail: string): boolean {
  return /S0E|season 0|special/i.test(detail)
}

function playInBackground(
  show: AllowlistedShow,
  episode: Episode,
  deepLink: string,
  mock: boolean,
  prepared: PreparedStream | null,
  gen: number,
  startAtSec = 0,
  launchId?: string,
) {
  void (async () => {
    const episodeLabel = `${playLabel(show, episode)} · ${episode.name}`
    try {
      // Never waste time on season 0 when skip-specials is on (stale cache / race).
      const storeNow = channelView(await readStore())
      if (storeNow.policy.skipSpecials && episode.season <= 0) {
        await updateStore((store) => {
          pushLaunch(store.runtime, {
            at: new Date().toISOString(),
            deepLink,
            showName: show.name,
            episodeLabel,
            mock: false,
            ok: false,
            detail: "Skipped season 0 special",
          })
        })
        scheduleSkipAfterFailure(`Skipped ${show.name} ${episodeLabel}`, gen)
        return
      }

      const launch = await playTopStream(show.imdbId, episode.season, episode.episode, {
        mock,
        prepared,
        notifyOnExit: true,
        kind: show.kind ?? "series",
        shouldLaunch: () => isCurrentGeneration(gen),
        startAtSec,
        launchId,
        skipIntros: storeNow.policy.skipIntros ?? DEFAULT_POLICY.skipIntros,
        skipHints: skipHintsFor(show, episode, storeNow.policy.skipSpecials),
      })
      if (launch.cancelled) {
        logEvent("play", "launch cancelled", { show: show.name, episodeLabel })
        return
      }
      // Stop or Next landed while the stream resolved: log the attempt, but
      // leave the panel to whatever replaced it.
      const current = isCurrentGeneration(gen)
      const after = await updateStore((store) => {
        pushLaunch(store.runtime, {
          at: new Date().toISOString(),
          deepLink,
          showName: show.name,
          episodeLabel,
          mock: launch.mock,
          ok: launch.ok,
          detail: launch.detail,
        })
        if (!current) return
        if (store.runtime.notice?.startsWith(STARTING_NOTICE)) store.runtime.notice = undefined
        if (!launch.ok) store.runtime.lastError = launch.detail
        const np = store.runtime.nowPlaying
        if (launch.ok && np?.episodeId === episode.id && (!launchId || np.launchId === launchId)) {
          // From here on, mpv's position is this episode's (see captureResumePoint).
          np.playerStarted = true
          orchState().busyWaits = 0
          // What the remote's Skip key can skip (only when mpv got the ranges).
          if (launch.skips?.length) np.skips = launch.skips
          else delete np.skips
          // Smart shuffle counts what really started, not what was only picked.
          // A replay keeps the first launch's "before", so Skip still undoes it.
          const before = recordPlay(store, show.id, episode.id)
          if (np.playedBefore === undefined) np.playedBefore = before
          // The episode really starts now, not when it was queued, so count its
          // runtime from here (resolving a stream can take a minute or more).
          if (!launch.mock) {
            np.advanceAt = advanceAtFrom(
              Date.now() - startAtSec * 1000,
              episodeMinutes(show, episode),
              store.policy.advanceBufferMinutes,
            )
          }
        }
      })
      if (launch.ok && !launch.mock && after.runtime.running && after.runtime.nowPlaying) {
        if (isCurrentGeneration(gen)) {
          scheduleAdvance(after.runtime.nowPlaying.advanceAt, gen, false)
          scheduleUpNext(after, gen)
          scheduleWatch(after, gen)
          const np = after.runtime.nowPlaying
          if (after.policy.discordPresence && np.playerStarted && np.episodeId === episode.id) {
            // Runtime, not advanceAt: that one includes the buffer minutes.
            showPresence(np, {
              startedAtMs: Date.now() - startAtSec * 1000,
              runtimeMinutes: episodeMinutes(show, episode),
              film: show.kind === "movie",
            })
          }
        }
      }
      // A launch that worked doesn't reset failStreak: mpv may still fail to
      // open the stream (see playerFailed). A minute of playback does (see scheduleWatch).
      if (!launch.ok) {
        if (current) clearPresence()
        if (launch.serverBusy) waitForBusyServer(launch.detail, gen)
        else scheduleSkipAfterFailure(launch.detail || "No playable stream", gen)
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to start stream"
      logEvent("play", "failed", { show: show.name, episodeLabel, error: message })
      if (!isCurrentGeneration(gen)) return
      clearPresence()
      await updateStore((store) => {
        store.runtime.lastError = message
        if (store.runtime.notice?.startsWith(STARTING_NOTICE)) store.runtime.notice = undefined
        pushLaunch(store.runtime, {
          at: new Date().toISOString(),
          deepLink,
          showName: show.name,
          episodeLabel,
          mock: false,
          ok: false,
          detail: message,
        })
      })
      scheduleSkipAfterFailure(message, gen)
    }
  })().catch(logFailure("playing in the background failed"))
}

/**
 * A chosen episode, not yet started. Callers save `store` first and only then
 * call `start()`, so the background player never races the save that records
 * what is playing.
 */
type Played = {
  batchId?: string
  store: AppStore
  gen: number
  start: () => void
}

async function playEpisode(
  store: AppStore,
  show: AllowlistedShow,
  episode: Episode,
  bingeRemaining: number,
  prepared: PreparedStream | null,
  gen: number,
  startAtSec = 0,
): Promise<Played> {
  const deepLink =
    show.kind === "movie"
      ? `stremio:///detail/movie/${show.imdbId}/${show.imdbId}?autoPlay=true`
      : buildEpisodeDeepLink(show.imdbId, episode.season, episode.episode)
  const runtimeMinutes = episodeMinutes(show, episode)
  const advanceAt = advanceAtFrom(
    Date.now() - startAtSec * 1000,
    runtimeMinutes,
    store.policy.advanceBufferMinutes,
  )

  const nowPlaying: NowPlaying = {
    showId: show.id,
    showName: show.name,
    imdbId: show.imdbId,
    episodeId: episode.id,
    season: episode.season,
    episode: episode.episode,
    episodeName: episode.name,
    label: playLabel(show, episode),
    deepLink,
    startedAt: new Date().toISOString(),
    advanceAt,
    poster: show.poster,
    ...(startAtSec > 0 ? { resumedFromSec: Math.floor(startAtSec) } : {}),
    launchId: newLaunchId(),
  }

  store.runtime.nowPlaying = nowPlaying
  store.runtime.bingeRemaining = bingeRemaining
  // A neutral note, not a warning; an older error no longer applies.
  store.runtime.notice = prepared ? `${STARTING_NOTICE} (prefetched)` : STARTING_NOTICE
  store.runtime.lastError = undefined
  store.progress[show.id] = episode.id
  pushLaunch(store.runtime, {
    at: nowPlaying.startedAt,
    deepLink,
    showName: show.name,
    episodeLabel: `${nowPlaying.label} · ${episode.name}`,
    mock: !!store.policy.mockLaunch,
    ok: true,
    detail: prepared
      ? `Queued — using warm stream ${streamKey(show.imdbId, episode.season, episode.episode)}`
      : "Queued — resolving top stream…",
  })

  // A slower pick that a newer one replaced must not take over the live timers.
  if (store.runtime.running && isCurrentGeneration(gen)) {
    // Rescheduled from the real start time once mpv opens (see playInBackground).
    scheduleAdvance(advanceAt, gen, store.policy.mockLaunch)
    // Prefetch the *next show* hop while this one plays (the slow path).
    scheduleShowPrefetch(show.id)
  }

  const mock = store.policy.mockLaunch
  return {
    store,
    gen,
    start: () =>
      playInBackground(show, episode, deepLink, mock, prepared, gen, startAtSec, nowPlaying.launchId),
  }
}

function launchKey(entry: LaunchLogEntry): string {
  return `${entry.at}|${entry.showName}|${entry.episodeLabel}|${entry.detail ?? ""}`
}

/**
 * Save what chooseAndPlay decided without overwriting anything else that
 * changed meanwhile (shelf edits, settings, launch log entries).
 */
async function persistPlayback(played: Played): Promise<AppStore> {
  const snap = played.store
  return updateStore((s) => {
    const lineup = activeLineup(s)
    if (lineup && lineup.channelId === activeChannelKey(snap)) {
      const rows = [...lineup.entries, ...lineup.reserve]
      const index = rows.findIndex((row) => row.id === played.batchId)
      if (index >= 0) {
        const [batch] = rows.splice(index, 1)
        if (rows[0]?.status === "playing") rows.shift()
        batch.status = "playing"
        rows.unshift(batch)
        lineup.entries = rows.splice(0, Math.max(1, lineup.entries.length))
        lineup.reserve = rows
      } else if (lineup.entries[0]?.status === "playing") {
        lineup.entries.shift()
      }
      lineup.revision++
      lineup.updatedAt = new Date().toISOString()
    }
    s.runtime.running = snap.runtime.running
    s.runtime.startedAt = snap.runtime.startedAt
    s.runtime.nowPlaying = snap.runtime.nowPlaying
    s.runtime.bingeRemaining = snap.runtime.bingeRemaining
    s.runtime.lastError = snap.runtime.lastError
    s.runtime.notice = snap.runtime.notice
    // Something new is playing, so an older resume point no longer applies.
    delete s.runtime.resume
    s.progress = { ...s.progress, ...snap.progress }
    const seen = new Set<string>()
    s.runtime.recentLaunches = [...snap.runtime.recentLaunches, ...s.runtime.recentLaunches]
      .filter((entry) => {
        const key = launchKey(entry)
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, 20)
  })
}

/**
 * Pick and queue the next episode. `gen` is taken by the caller before any
 * network wait, so a Stop during episode loading wins, and so the caller
 * knows which attempt failed if this throws.
 */
async function chooseAndPlay(
  shelf: AppStore,
  gen: number,
  opts?: { forceNewShow?: boolean; resume?: ResumePoint },
): Promise<Played> {
  const resume = opts?.resume
  const store = channelView(shelf)
  const planned = await lineupTarget(shelf, opts?.forceNewShow, resume)
  if (planned) {
    const { show, episode, batchId, bingeRemainingAfter } = planned
    const slot = takePrefetchFor(store, show.id, episode.id)
    const position = resume?.episodeId === episode.id ? resume.positionSec : 0
    const played = await playEpisode(store, show, episode, bingeRemainingAfter, slot?.prepared ?? null, gen, position)
    return { ...played, batchId }
  }
  const resumeShow = resume && store.shows.find((s) => s.id === resume.showId && s.enabled)
  const skipSpecials = store.policy.skipSpecials
  const all = resumeShow ? await loadEpisodes(resumeShow, skipSpecials).catch(() => []) : []
  const resumeEpisode: Episode | undefined = resume && (all.find((e) => e.id === resume.episodeId) ?? {
    id: resume.episodeId,
    season: resume.season,
    episode: resume.episode,
    name: resume.episodeName,
  })
  // The show's settings may have changed since Stop (episode excluded, seasons
  // narrowed, specials turned off): then start afresh instead.
  if (
    resume &&
    resumeShow &&
    resumeEpisode &&
    episodeAllowed(resumeShow, resumeEpisode) &&
    !(skipSpecials && resumeShow.kind !== "movie" && resumeEpisode.season <= 0)
  ) {
    const episode = resumeEpisode
    const episodes = playableEpisodes(resumeShow, all)
    // A film or one-episode show (when known) doesn't binge.
    const once = resumeShow.kind === "movie" || episodes.length === 1
    return playEpisode(
      store,
      resumeShow,
      episode,
      once ? 0 : effectiveBinge(resumeShow, store.policy) - 1,
      null,
      gen,
      resume.positionSec,
    )
  }

  // "Up next" already named the next episode on screen: play that one.
  const announced = takeAnnouncedPick(store, opts)
  if (announced) {
    const slot = takePrefetchFor(store, announced.show.id, announced.episode.id)
    return playEpisode(
      store,
      announced.show,
      announced.episode,
      announced.bingeRemainingAfter,
      slot?.prepared ?? null,
      gen,
    )
  }

  // Prefer a warm show-hop prefetch when we're actually hopping shows.
  if (opts?.forceNewShow || store.runtime.bingeRemaining <= 0) {
    const warm = warmTarget(store)
    const slot = warm && takePrefetchFor(store, warm.show.id, warm.episode.id)
    if (warm && slot) {
      return playEpisode(store, warm.show, slot.episode, warm.bingeRemainingAfter, slot.prepared, gen)
    }
  }

  const target = await pickNextTarget(store, opts)

  const slot = takePrefetchFor(store, target.show.id, target.episode.id)
  return playEpisode(
    store,
    target.show,
    target.episode,
    target.bingeRemainingAfter,
    slot?.prepared ?? null,
    gen,
  )
}

/**
 * The prepared show hop, if it still fits: the shelf may have changed since
 * (show turned off, episode excluded, seasons narrowed).
 */
function warmTarget(store: AppStore): Target | null {
  const warm = orchState().prefetch
  if (!warm?.forceNewShow || Date.now() - warm.at >= 50 * 60_000) return null
  // Picked for another channel (switched since): this channel picks afresh.
  if (warm.channelId !== activeChannelKey(store)) return null
  const show = store.shows.find((s) => s.id === warm.show.id && s.enabled)
  if (!show || show.id === store.runtime.nowPlaying?.showId) return null
  if (!episodeAllowed(show, warm.episode)) return null
  return {
    show,
    episode: warm.episode,
    // The show's binge count may have been lowered since it was prepared.
    bingeRemainingAfter: Math.max(0, Math.min(warm.bingeRemainingAfter, effectiveBinge(show, store.policy) - 1)),
    forceNewShow: true,
  }
}

/**
 * The pick "Up next" announced over the episode that is ending, if it still
 * fits. It is used once: any advance after that launch clears it.
 */
function takeAnnouncedPick(store: AppStore, opts?: { forceNewShow?: boolean }): Target | null {
  const state = orchState()
  const planned = state.upNext
  state.upNext = null
  const np = store.runtime.nowPlaying
  if (!planned || !np?.launchId || planned.launchId !== np.launchId) return null
  if (planned.channelId !== activeChannelKey(store)) return null
  const show = store.shows.find((s) => s.id === planned.target.show.id && s.enabled)
  if (!show || !episodeAllowed(show, planned.target.episode)) return null
  // "New show" must leave the current one; an announced pick from it won't do.
  if (opts?.forceNewShow && show.id === np.showId) return null
  const sameShow = show.id === np.showId
  // Never the episode that is on now (a skip or "never" of it).
  if (sameShow && planned.target.episode.id === np.episodeId) return null
  // The binge count may have been lowered since the announcement: a binge
  // that is over by now hops instead, and the count left never grows.
  if (sameShow && store.runtime.bingeRemaining <= 0) return null
  const limits = [planned.target.bingeRemainingAfter, effectiveBinge(show, store.policy) - 1]
  if (sameShow) limits.push(store.runtime.bingeRemaining - 1)
  return { ...planned.target, show, bingeRemainingAfter: Math.max(0, Math.min(...limits)) }
}

/** Resume points older than this are dropped; by then you'd rather start fresh. */
const RESUME_MAX_AGE_MS = 3 * 24 * 60 * 60_000
/** Skip resuming the first and last bits of an episode. */
const RESUME_MIN_SEC = 60
const RESUME_TAIL_SEC = 120
/** Start a little earlier than where it stopped, to catch the thread again. */
const RESUME_REWIND_SEC = 5

function usableResume(resume: ResumePoint | undefined, now = Date.now()): ResumePoint | undefined {
  if (!resume) return undefined
  if (now - Date.parse(resume.savedAt) > RESUME_MAX_AGE_MS) return undefined
  return resume
}

/** Where playback was when it stopped, in seconds (null: not known). */
export type StopPosition = { position: number | null; duration: number | null }

/**
 * Where to pick up next time. Asks mpv for its position unless `known` says
 * already (mpv reports it itself when you close the window).
 */
async function captureResumePoint(known?: StopPosition): Promise<ResumePoint | undefined> {
  const store = await readStore()
  const np = store.runtime.nowPlaying
  if (!store.runtime.running || !np || store.policy.mockLaunch) return undefined
  // While Next resolves a stream, mpv still shows the previous episode: its
  // position isn't this episode's.
  if (!known && np.launchId && !np.playerStarted) return undefined
  const playback = known ?? (await readPlayback())
  const position = playback?.position
  const duration = playback?.duration
  if (position == null || position < RESUME_MIN_SEC) return undefined
  if (duration != null && duration - position < RESUME_TAIL_SEC) return undefined
  return {
    showId: np.showId,
    episodeId: np.episodeId,
    season: np.season,
    episode: np.episode,
    episodeName: np.episodeName,
    label: np.label,
    positionSec: Math.max(0, Math.floor(position) - RESUME_REWIND_SEC),
    savedAt: new Date().toISOString(),
  }
}

function formatClock(totalSec: number): string {
  const h = Math.floor(totalSec / 3600)
  const m = Math.floor((totalSec % 3600) / 60)
  const sec = totalSec % 60
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m)
  return `${h > 0 ? `${h}:` : ""}${mm}:${String(sec).padStart(2, "0")}`
}

function describeResume(resume: ResumePoint): string {
  return `Start picks up ${resume.label} at ${formatClock(resume.positionSec)}`
}

/**
 * Runs once when the server starts (see instrumentation.ts). A status read
 * never changes anything, so whatever a restart lost is set up here.
 */
export async function initOrchestrator(): Promise<void> {
  const store = await readStore()
  if (!store.runtime.running) return
  // Catches a sleep time that passed while the app was restarting.
  if (sleepDue(store)) {
    await stopTv({ notice: SLEEP_NOTICE })
    return
  }
  restoreAfterRestart(store)
  if (store.runtime.sleep?.at && !orchState().sleepTimer) {
    armSleepTimer(store.runtime.sleep.at)
  }
}

/**
 * Timers live in memory, so a server restarted while TV mode runs (an update,
 * a crash) has none: nothing would move on if mpv's "ended" report got lost,
 * and the keep-awake helper ended with the old server. Startup sets them up
 * again from what the store remembers.
 */
function restoreAfterRestart(store: AppStore) {
  const state = orchState()
  if (state.restored) return
  state.restored = true
  const np = store.runtime.nowPlaying
  if (np && !state.timer) {
    logEvent("play", "restoring the advance timer after a restart", { advanceAt: np.advanceAt })
    scheduleAdvance(np.advanceAt, state.generation, store.policy.mockLaunch)
  }
  if (np?.playerStarted && !state.upNextTimer) scheduleUpNext(store, state.generation)
  if (np?.playerStarted && !state.watchTimer) scheduleWatch(store, state.generation)
  refreshPresence(store)
  if (store.policy.stayAwake) void setStayAwake(true).catch(logFailure("stay-awake failed"))
}

const SLEEP_NOTICE = "Stopped by the sleep timer"
/** Longest sleep timer, so a typo can't leave one set for weeks. */
export const MAX_SLEEP_MINUTES = 12 * 60

function sleepDue(store: AppStore, now = Date.now()): boolean {
  const at = store.runtime.sleep?.at
  return !!at && Date.parse(at) <= now
}

function clearSleepTimer() {
  const state = orchState()
  if (state.sleepTimer) clearTimeout(state.sleepTimer)
  state.sleepTimer = null
}

function armSleepTimer(atIso: string) {
  clearSleepTimer()
  const delay = Math.max(0, Date.parse(atIso) - Date.now())
  orchState().sleepTimer = setTimeout(() => {
    orchState().sleepTimer = null
    void readStore()
      .then((store) => {
        if (store.runtime.running && store.runtime.sleep?.at === atIso) {
          return stopTv({ notice: SLEEP_NOTICE })
        }
      })
      .catch(logFailure("sleep timer failed"))
  }, delay)
}

/**
 * Set the sleep timer: a number of minutes from now, "episode" to stop when the
 * current episode ends, or null to turn it off.
 */
export async function setSleepTimer(value: number | "episode" | null): Promise<AppStore> {
  clearSleepTimer()
  if (value === null) {
    return updateStore((s) => {
      delete s.runtime.sleep
    })
  }
  if (value === "episode") {
    return updateStore((s) => {
      s.runtime.sleep = { afterEpisode: true }
    })
  }
  const minutes = Math.round(value)
  if (!Number.isFinite(minutes) || minutes < 1 || minutes > MAX_SLEEP_MINUTES) {
    throw new Error(`Sleep timer must be between 1 and ${MAX_SLEEP_MINUTES} minutes`)
  }
  const at = new Date(Date.now() + minutes * 60_000).toISOString()
  const store = await updateStore((s) => {
    s.runtime.sleep = { at }
  })
  armSleepTimer(at)
  return store
}

export async function startTv(): Promise<AppStore> {
  const state = orchState()
  clearTimers()
  clearPlannedPicks()
  state.failStreak = 0
  state.pickFailStreak = 0
  state.busyWaits = 0
  state.restored = true
  state.generation += 1

  let resume: ResumePoint | undefined
  let store = await updateStore((s) => {
    resume = usableResume(s.runtime.resume)
    s.runtime.running = true
    s.runtime.startedAt = new Date().toISOString()
    s.runtime.lastError = undefined
    s.runtime.notice = undefined
    // A finished timer from last night shouldn't stop tonight's session.
    if (s.runtime.sleep?.at && Date.parse(s.runtime.sleep.at) <= Date.now()) {
      delete s.runtime.sleep
    }
    s.runtime.bingeRemaining = 0
    s.runtime.nowPlaying = null
  })

  if (store.policy.stayAwake) {
    void setStayAwake(true).catch(logFailure("stay-awake failed"))
  }
  if (store.runtime.sleep?.at) armSleepTimer(store.runtime.sleep.at)

  // Warm episode lists for the channel so show hops don't wait on Cinemeta.
  const view = channelView(store)
  void Promise.all(
    view.shows
      .filter((s) => s.enabled)
      .slice(0, 12)
      .map((s) => loadEpisodes(s, view.policy.skipSpecials).catch(() => [])),
  )

  const gen = ++state.generation
  try {
    const played = await chooseAndPlay(store, gen, { resume })
    // Stop (or another action) may have landed while episodes were loading.
    if (!isCurrentGeneration(played.gen)) return readStore()
    store = await persistPlayback(played)
    played.start()
  } catch (err) {
    // A Stop or Next that landed meanwhile owns the state now.
    if (!isCurrentGeneration(gen)) return readStore()
    const message = err instanceof Error ? err.message : "Failed to start TV mode"
    store = await updateStore((s) => {
      s.runtime.running = false
      s.runtime.lastError = message
      s.runtime.notice = undefined
    })
    void setStayAwake(false).catch(logFailure("releasing stay-awake failed"))
    return store
  }

  return store
}

export async function stopTv(opts?: {
  notice?: string
  /** Playback position when mpv has already closed and can't be asked. */
  stoppedAt?: StopPosition
  /** Don't remember the spot (the episode was turned down, not paused for later). */
  forgetSpot?: boolean
}): Promise<AppStore> {
  clearTimers()
  clearSleepTimer()
  clearPlannedPicks()
  orchState().restored = true
  // Bump first, so a stream that resolves while mpv is asked for its position can't launch.
  orchState().generation += 1
  clearPresence()
  void setStayAwake(false).catch(logFailure("releasing stay-awake failed"))
  const resume = opts?.forgetSpot ? undefined : await captureResumePoint(opts?.stoppedAt)
  await stopPlayer()
  clearBrowserLaunch()
  orchState().lastSeen = null
  orchState().rescues = null
  orchState().watchFor = null
  orchState().stalls = null
  orchState().cacheWait = null
  // Free the torrents Nightscreen opened on the streaming server.
  void releaseEngines(STREAM_SERVER)
  return updateStore((store) => {
    const wasRunning = store.runtime.running
    releaseBatch(store)
    store.runtime.running = false
    delete store.runtime.sleep
    if (wasRunning && resume) store.runtime.resume = resume
    const resumeNote = wasRunning && resume ? describeResume(resume) : undefined
    store.runtime.notice = [opts?.notice, resumeNote].filter(Boolean).join(". ") || undefined
    // A stream that was still resolving is now dropped, so don't leave the
    // panel saying it is starting.
    if (store.runtime.lastError?.startsWith("Starting stream")) {
      store.runtime.lastError = undefined
    }
  })
}

/**
 * True when an exit report comes from an mpv that isn't the current episode's
 * (an older one still open while Next resolved a stream). Reports without an
 * id, from an older wrapper script, are trusted as before.
 */
function isStaleReport(store: AppStore, launchId?: string): boolean {
  const current = store.runtime.nowPlaying?.launchId
  const stale = !!launchId && !!current && launchId !== current
  if (stale) logEvent("play", "ignored a report from an older player", { launchId, current })
  return stale
}

/**
 * The player window was closed by hand (q or the close button). That means
 * stop, not "the episode is over", so TV mode stops and remembers the spot.
 */
export async function playerClosed(stoppedAt?: StopPosition, launchId?: string): Promise<AppStore> {
  const store = await readStore()
  if (!store.runtime.running || isStaleReport(store, launchId)) return store
  return stopTv({ notice: "Stopped because the player was closed", stoppedAt })
}

/** mpv reached the end of the episode: on to the next one. */
export async function playerEnded(launchId?: string): Promise<AppStore> {
  const store = await readStore()
  if (isStaleReport(store, launchId)) return store
  if (await rescueFromServerCrash(store, launchId).catch(() => false)) return readStore()
  // "ended" follows normal binge rules (and uses a warm show prefetch when hopping).
  return advance("ended")
}

/**
 * mpv exited with an error, usually a stream it couldn't open. Skip ahead now
 * instead of leaving the screen empty until the episode's time is up.
 */
export async function playerFailed(launchId?: string, code?: number): Promise<AppStore> {
  const store = await readStore()
  if (!store.runtime.running || isStaleReport(store, launchId)) return store
  if (await rescueFromServerCrash(store, launchId).catch(() => false)) return readStore()
  const np = store.runtime.nowPlaying
  const what = np ? `${np.showName} ${np.label}` : "the stream"
  const who = playbackTarget() === "browser" ? "the browser" : "mpv"
  const detail = `${who} couldn't play ${what}${code != null && code >= 0 ? ` (exit code ${code})` : ""}`
  logEvent("play", "player failed", { detail, launchId })
  clearPresence()
  const after = await updateStore((s) => {
    if (!np) return
    // mpv never showed it, so smart shuffle shouldn't count it as watched.
    const live = s.runtime.nowPlaying
    if (live && live.launchId === np.launchId && live.playedBefore !== undefined) {
      unrecordPlay(s, live.showId, live.episodeId, live.playedBefore)
      delete live.playedBefore
    }
    pushLaunch(s.runtime, {
      at: new Date().toISOString(),
      deepLink: np.deepLink,
      showName: np.showName,
      episodeLabel: `${np.label} · ${np.episodeName}`,
      mock: false,
      ok: false,
      detail,
    })
  })
  scheduleSkipAfterFailure(detail, orchState().generation)
  return after
}

type AdvanceReason = "auto" | "next" | "skip-show" | "ended"

export async function advance(
  reason: AdvanceReason = "next",
  opts?: {
    requireRunning?: boolean
    /**
     * Throw when no episode can be picked, instead of keeping the old one on
     * (for a caller that can't leave it playing: "Not this one" → Turn off show).
     */
    throwOnPickFailure?: boolean
  },
): Promise<AppStore> {
  let store = await readStore()
  // Automatic advances (timer, mpv exit, skip after a failure) must never turn
  // TV mode back on after Stop. Only a manual Next / New show may do that.
  const automatic = reason === "auto" || reason === "ended" || !!opts?.requireRunning
  if (!store.runtime.running && automatic) {
    return store
  }
  // The sleep timer wins over moving on to the next episode.
  if (automatic && (store.runtime.sleep?.afterEpisode || sleepDue(store))) {
    return stopTv({ notice: SLEEP_NOTICE })
  }
  const state = orchState()
  state.restored = true
  clearTimers()
  // An episode that played to its end, or the user moving on by hand, ends a
  // run of failures. Skips after a failure (requireRunning) keep counting.
  if (!opts?.requireRunning) state.failStreak = 0
  const wasRunning = store.runtime.running
  const playing = store.runtime.nowPlaying
  if (!wasRunning) {
    store.runtime.running = true
    store.runtime.startedAt = store.runtime.startedAt ?? new Date().toISOString()
    store.runtime.notice = undefined
  }
  const gen = ++state.generation
  try {
    // "ended" follows normal binge rules; skip-show always hops.
    const played = await chooseAndPlay(store, gen, { forceNewShow: reason === "skip-show" })
    if (!isCurrentGeneration(played.gen)) return readStore()
    state.pickFailStreak = 0
    store = await persistPlayback(played)
    played.start()
    if (store.policy.stayAwake) {
      void setStayAwake(true).catch(logFailure("stay-awake failed"))
    }
    return store
  } catch (err) {
    // A Stop or another Next landed meanwhile and owns the state now.
    if (!isCurrentGeneration(gen)) return readStore()
    const message = err instanceof Error ? err.message : "Advance failed"
    logEvent("play", "advance failed", { reason, error: message })
    // Nothing plays after an automatic advance, so keep trying for a while.
    if (automatic) return retryAdvanceLater(message, reason, gen)
    if (opts?.throwOnPickFailure) throw err
    // A manual Next that failed leaves the old episode playing: keep its
    // timers (the fallback advance and "Up next", which clearTimers dropped).
    if (wasRunning && playing) {
      scheduleAdvance(playing.advanceAt, gen, store.policy.mockLaunch)
      if (playing.playerStarted) {
        scheduleUpNext(store, gen)
        scheduleWatch(store, gen)
      }
    }
    return updateStore((s) => {
      s.runtime.lastError = message
    })
  }
}

export async function replayCurrent(opts?: { startAtSec?: number; notice?: string }): Promise<AppStore> {
  const store = await readStore()
  const np = store.runtime.nowPlaying
  if (!np) {
    throw new Error("Nothing is playing.")
  }
  const show = store.shows.find((s) => s.id === np.showId)
  if (!show) {
    throw new Error("Show no longer on shelf.")
  }
  const state = orchState()
  const gen = ++state.generation
  // A new launch: reports from the mpv being replaced no longer count.
  const launchId = newLaunchId()
  const after = await updateStore((s) => {
    s.runtime.notice = opts?.notice ?? STARTING_NOTICE
    s.runtime.lastError = undefined
    if (s.runtime.nowPlaying?.episodeId === np.episodeId) {
      s.runtime.nowPlaying.launchId = launchId
      s.runtime.nowPlaying.playerStarted = false
      delete s.runtime.nowPlaying.skips
    }
  })
  playInBackground(
    show,
    {
      id: np.episodeId,
      season: np.season,
      episode: np.episode,
      name: np.episodeName,
    },
    np.deepLink,
    store.policy.mockLaunch,
    null,
    gen,
    opts?.startAtSec ?? 0,
    launchId,
  )
  return after
}

/** "Not this one": what to do about the episode that is on. */
export type NotThisOne = "skip" | "never" | "drop-show"

/** The episode named in a "Not this one" request is no longer the one playing. */
export class NotPlayingError extends Error {}

/**
 * Move off the episode that is on now.
 * - skip: play something else, as Next does, but the episode doesn't count as
 *   watched (smart shuffle still sees it as unplayed, or as played when it
 *   was before).
 * - never: also never pick this episode again (the show's excludedEpisodes).
 * - drop-show: turn the show off on the shelf and hop to another one; with no
 *   other show on, TV mode stops.
 * `episodeId` and `launchId` are what the button was showing: if something
 * else is on by now (or the same episode was reopened), nothing changes and
 * NotPlayingError is thrown, so a late tap can't hit the wrong episode. The
 * check runs inside the store update, so nothing can slip in between.
 */
export async function notThisOne(kind: NotThisOne, episodeId?: string, launchId?: string): Promise<AppStore> {
  let np: NowPlaying | null = null
  let action: NotThisOne = kind
  let enabledLeft = 0
  let channelName: string | null = null
  const after = await updateStore((s) => {
    const live = s.runtime.nowPlaying
    if (!live) throw new NotPlayingError("Nothing is playing.")
    if ((episodeId && episodeId !== live.episodeId) || (launchId && launchId !== live.launchId)) {
      throw new NotPlayingError("That episode isn't playing any more.")
    }
    np = { ...live }
    const current = s.shows.find((item) => item.id === live.showId)
    // A film has one "episode": never playing it again is turning it off.
    action = kind === "never" && current?.kind === "movie" ? "drop-show" : kind
    // Every way out of "Not this one" means it wasn't watched.
    const before = live.playedBefore
    if (before !== undefined) {
      unrecordPlay(s, live.showId, live.episodeId, before)
      delete live.playedBefore
    }
    if (current && action === "never") excludeEpisode(current, live.episodeId)
    if (current && action === "drop-show") current.enabled = false
    const channel = activeChannel(s)
    channelName = channel?.name ?? null
    enabledLeft = enabledInChannel(s, channel)
  })
  const was = np as NowPlaying | null
  if (!was) return after
  logEvent("play", "not this one", { action, show: was.showName, episode: was.episodeId })
  if (!after.runtime.running) return after
  if (action !== "drop-show") return advance("next")
  const stopped = (why: string) =>
    stopTv({ notice: `Turned off ${was.showName}. ${why}, so TV mode stopped`, forgetSpot: true })
  const inChannel = channelName ? ` in “${channelName}”` : ""
  if (enabledLeft === 0) return stopped(`No other show${inChannel} is on`)
  try {
    return await advance("skip-show", { throwOnPickFailure: true })
  } catch (err) {
    // The other shows have nothing to play: don't leave the dropped show on screen.
    const message = err instanceof Error ? err.message : String(err)
    return stopped(
      message.startsWith("None of the shows")
        ? `None of the other shows${inChannel} has episodes to play right now`
        : `No other show could be picked (${message})`,
    )
  }
}

/** A channel request that can't be done, with the HTTP status to answer with. */
export class ChannelError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

/**
 * Forget picks made for the channel that was active (the prepared show hop
 * and the "Up next" pick), after a switch or an edit of the active channel.
 * The episode on screen and its timers stay as they are: no new generation.
 * When "Up next" was already on screen, the new pick is announced instead,
 * and the next show of the new channel is warmed while this episode plays.
 */
export function replanPicks(): void {
  const state = orchState()
  const announced = state.upNext
  clearPlannedPicks()
  const gen = state.generation
  void readStore()
    .then((store) => {
      const np = store.runtime.nowPlaying
      if (!store.runtime.running || !np || !isCurrentGeneration(gen)) return
      scheduleShowPrefetch(np.showId)
      if (announced && announced.launchId === np.launchId) return announceUpNext(gen, announced.launchId)
    })
    .catch(logFailure("replanning after a channel change failed"))
}

async function saveQuietResume(position: number, duration: number | null): Promise<void> {
  const resume = await captureResumePoint({ position, duration })
  if (!resume) return
  await updateStore((s) => {
    if (s.runtime.running) s.runtime.resume = resume
  })
}

async function finishTakeover(): Promise<void> {
  if (!consumeMpvStopAfterTakeover()) return
  await stopPlayer()
  const device = playbackHolder().device
  logEvent("play", "playback target", { target: "browser", device })
  await updateStore((s) => {
    s.runtime.notice = device ? `Watching on ${device}` : "Watching in the browser"
  })
}

setBrowserQuietHook((position, duration) => {
  void saveQuietResume(position, duration).catch(logFailure("saving the browser's last position failed"))
})
setTakeoverCommitHook(() => finishTakeover())

/**
 * Takeover only: one holder at a time. Asking for the browser starts a pending
 * takeover; mpv keeps playing until the browser reports first playable data.
 * Cancel or failure leaves ownership unchanged. Handback resumes mpv at the
 * browser's last reported position. `device` is a short label the browser
 * sends (e.g. iphone).
 */
export async function setPlaybackTarget(target: PlaybackTarget, device?: string): Promise<AppStore> {
  const previous = playbackTarget()
  if (target === "browser") {
    if (previous === "browser") {
      setPlaybackHolder("browser", device)
      return readStore()
    }
    const playback = await getPlaybackState().catch(() => null)
    if (playback?.position != null) noteBrowserStartAt(playback.position)
    beginTakeover(device)
    logEvent("play", "browser takeover preparing", { device })
    return readStore()
  }
  if (takeoverPending()) {
    cancelTakeover()
    logEvent("play", "browser takeover cancelled")
    return readStore()
  }
  if (previous === "mpv") {
    setPlaybackHolder("mpv")
    return readStore()
  }
  const store = await readStore()
  const np = store.runtime.nowPlaying
  const playing = !!(store.runtime.running && np?.playerStarted && !store.policy.mockLaunch)
  let startAtSec = 0
  if (playing) {
    const playback = await readPlayback()
    if (playback?.position != null && playback.position > 0) startAtSec = Math.max(0, Math.floor(playback.position))
  }
  setPlaybackHolder("mpv")
  clearBrowserLaunch()
  logEvent("play", "playback target", { target: "mpv", startAtSec })
  if (playing) {
    return replayCurrent({
      startAtSec,
      notice: "Playing on this computer again",
    })
  }
  return readStore()
}

/**
 * Pick from another channel (null: Everything). The episode on now keeps
 * playing and the next pick comes from the new channel; with `now`, the new
 * channel starts at once, as Next does (and TV mode starts if it was off).
 * A channel with no show turned on can't be picked.
 */
export async function switchChannel(channelId: string | null, opts?: { now?: boolean }): Promise<AppStore> {
  let changed = false
  const store = await updateStore((s) => {
    const target = channelId === null ? null : (s.channels?.find((c) => c.id === channelId) ?? null)
    if (channelId !== null && !target) throw new ChannelError("That channel doesn't exist any more.", 404)
    if (target && enabledInChannel(s, target) === 0) throw new ChannelError(emptyChannelMessage(target), 400)
    changed = activeChannelKey(s) !== (target?.id ?? null)
    if (changed) releaseBatch(s)
    s.runtime.activeChannelId = target?.id ?? null
    if (!changed) return
    // A binge of the old channel's show ends here: the next pick is the new channel's.
    s.runtime.bingeRemaining = 0
    if (s.runtime.running && !opts?.now) {
      s.runtime.notice = `Channel: ${channelLabel(target)}. The next pick comes from it.`
    }
  })
  if (changed) {
    logEvent("play", "channel", { channel: channelLabel(activeChannel(store)), now: !!opts?.now })
    // Switching now starts afresh below; otherwise plan the new channel's next pick.
    if (opts?.now) clearPlannedPicks()
    else replanPicks()
  }
  if (opts?.now) return advance("next")
  return store
}

