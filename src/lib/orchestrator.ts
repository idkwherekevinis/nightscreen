import { execFile as execFileCb } from "child_process"
import { promisify } from "util"
import { episodesFromMeta, getSeriesMeta } from "@/lib/cinemeta"
import { logEvent } from "@/lib/log"
import { getPlaybackState } from "@/lib/mpv-ipc"
import {
  isPlayerRunning,
  playTopStream,
  prepareTopStream,
  streamKey,
  type PreparedStream,
} from "@/lib/player"
import { readStore, updateStore } from "@/lib/store"
import { buildEpisodeDeepLink, setStayAwake } from "@/lib/stremio"
import type {
  AllowlistedShow,
  AppStore,
  Episode,
  LaunchLogEntry,
  NowPlaying,
  ResumePoint,
  TvRuntime,
} from "@/lib/types"

type PrefetchSlot = {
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
  /** Sleep timer; kept apart from the episode timers, which reset on every hop. */
  sleepTimer?: ReturnType<typeof setTimeout> | null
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
/** Give up waiting for mpv this long after the expected end and move on anyway. */
const MAX_OVERRUN_MS = 90 * 60_000

const execFile = promisify(execFileCb)

async function stopPlayer(): Promise<void> {
  await execFile("pkill", ["-x", "mpv"]).catch(() => undefined)
}

function clearTimers() {
  const state = orchState()
  if (state.timer) clearTimeout(state.timer)
  if (state.prefetchTimer) clearTimeout(state.prefetchTimer)
  state.timer = null
  state.prefetchTimer = null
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

function nextContinueEpisode(
  episodes: Episode[],
  lastEpisodeId?: string,
): Episode | null {
  if (episodes.length === 0) return null
  if (!lastEpisodeId) return episodes[0]!
  const idx = episodes.findIndex((e) => e.id === lastEpisodeId)
  if (idx < 0) return episodes[0]!
  return episodes[(idx + 1) % episodes.length]!
}

function randomEpisode(episodes: Episode[]): Episode | null {
  if (episodes.length === 0) return null
  return episodes[Math.floor(Math.random() * episodes.length)]!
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

/**
 * Fallback advance. The main signal is mpv exiting at the end of the file
 * (scripts/mpv-play.sh posts "ended"). This timer only matters when that
 * signal never arrives, so it waits while mpv is still open (a pause or a
 * slow start must not cut the episode off), up to MAX_OVERRUN_MS.
 */
function scheduleAdvance(advanceAtIso: string, gen: number, mock: boolean) {
  const state = orchState()
  if (state.timer) clearTimeout(state.timer)
  const deadline = new Date(advanceAtIso).getTime()
  const giveUpAt = deadline + MAX_OVERRUN_MS

  const check = async () => {
    if (!isCurrentGeneration(gen)) return
    if (!mock && Date.now() < giveUpAt && (await isPlayerRunning())) {
      if (!isCurrentGeneration(gen)) return
      state.timer = setTimeout(() => void check(), PLAYER_RECHECK_MS)
      return
    }
    try {
      await advance("auto")
    } catch (err) {
      await updateStore((store) => {
        store.runtime.lastError =
          err instanceof Error ? err.message : "Auto-advance failed"
      })
    }
  }

  const delay = Math.max(15_000, deadline - Date.now() + 5_000)
  state.timer = setTimeout(() => void check(), delay)
}

function advanceAtFrom(startMs: number, runtimeMinutes: number, bufferMinutes: number): string {
  return new Date(startMs + (runtimeMinutes + bufferMinutes) * 60_000).toISOString()
}

async function pickNextTarget(
  store: AppStore,
  opts?: { forceNewShow?: boolean },
): Promise<{
  show: AllowlistedShow
  episode: Episode
  bingeRemainingAfter: number
  forceNewShow: boolean
} | null> {
  const enabled = store.shows.filter((s) => s.enabled)
  if (enabled.length === 0) return null

  const current = store.runtime.nowPlaying
  let bingeRemaining = store.runtime.bingeRemaining
  let show: AllowlistedShow | null = null
  let forceNewShow = !!opts?.forceNewShow

  const stayWithShow =
    !forceNewShow &&
    current &&
    bingeRemaining > 0 &&
    enabled.some((s) => s.id === current.showId)

  if (stayWithShow) {
    show = enabled.find((s) => s.id === current!.showId) ?? null
  } else {
    forceNewShow = true
    show = pickWeightedShow(enabled, current?.showId)
    bingeRemaining = Math.max(1, store.policy.bingeCount)
  }

  if (!show) return null

  const episodes = await loadEpisodes(show, store.policy.skipSpecials)
  if (episodes.length === 0) return null

  let episode: Episode | null
  if (store.policy.mode === "random-episode") {
    episode = randomEpisode(episodes)
  } else {
    episode = nextContinueEpisode(episodes, store.progress[show.id])
  }
  if (!episode) return null

  return {
    show,
    episode,
    bingeRemainingAfter: bingeRemaining - 1,
    forceNewShow,
  }
}

/** Warm the next *show* hop (Torrentio + create) while the current anime plays. */
function scheduleShowPrefetch(store: AppStore, currentShowId: string) {
  const state = orchState()
  if (state.prefetchTimer) clearTimeout(state.prefetchTimer)
  // Start warming a few seconds in — don't compete with the current create.
  state.prefetchTimer = setTimeout(() => {
    void warmNextShow(store, currentShowId)
  }, 8_000)
}

async function warmNextShow(storeSnapshot: AppStore, currentShowId: string) {
  const state = orchState()
  if (state.prefetching) return
  state.prefetching = true
  const gen = state.generation
  try {
    const store = await readStore()
    if (!store.runtime.running || store.runtime.nowPlaying?.showId !== currentShowId) {
      return
    }
    // Always prefetch as a show hop so the expensive path is warm.
    const target = await pickNextTarget(store, { forceNewShow: true })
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
  void storeSnapshot
}

function takePrefetchFor(
  showId: string,
  episodeId: string,
): PrefetchSlot | null {
  const state = orchState()
  const slot = state.prefetch
  if (!slot) return null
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

function scheduleSkipAfterFailure(detail: string, gen: number) {
  if (!isCurrentGeneration(gen)) {
    logEvent("play", "skip dropped (superseded)", { detail })
    return
  }
  logEvent("play", "skip", { detail })
  const state = orchState()
  state.failStreak += 1
  if (state.failStreak > 8) {
    // Turn TV mode off properly, or the laptop would be kept awake all night.
    const skips = state.failStreak
    clearTimers()
    clearSleepTimer()
    state.prefetch = null
    state.generation += 1
    void setStayAwake(false)
    void updateStore((store) => {
      store.runtime.lastError = `${detail} (gave up after ${skips} skips)`
      store.runtime.running = false
      delete store.runtime.sleep
    })
    return
  }
  void updateStore((store) => {
    store.runtime.lastError = `${detail} — skipping…`
  })
  // Prefer hopping show after a dead special / empty catalog hit.
  const reason = episodeLooksLikeSpecial(detail) || state.failStreak >= 2 ? "skip-show" : "next"
  setTimeout(() => {
    // Stop or a manual Next may have landed during the delay.
    if (!isCurrentGeneration(gen)) return
    void advance(reason, { requireRunning: true }).catch(() => undefined)
  }, 400)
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
) {
  void (async () => {
    const episodeLabel = `S${episode.season}E${episode.episode} · ${episode.name}`
    try {
      // Never waste time on season 0 when skip-specials is on (stale cache / race).
      const storeNow = await readStore()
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
      })
      if (launch.cancelled) {
        logEvent("play", "launch cancelled", { show: show.name, episodeLabel })
        return
      }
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
        if (!launch.ok) {
          store.runtime.lastError = launch.detail
        } else if (store.runtime.lastError?.startsWith("Starting stream")) {
          store.runtime.lastError = undefined
        }
        // The episode really starts now, not when it was queued, so count its
        // runtime from here (resolving a stream can take a minute or more).
        const np = store.runtime.nowPlaying
        if (launch.ok && !launch.mock && np?.episodeId === episode.id) {
          np.advanceAt = advanceAtFrom(
            Date.now() - startAtSec * 1000,
            episode.runtimeMinutes ?? show.runtimeMinutes ?? 22,
            store.policy.advanceBufferMinutes,
          )
        }
      })
      if (launch.ok && !launch.mock && after.runtime.running && after.runtime.nowPlaying) {
        if (isCurrentGeneration(gen)) {
          scheduleAdvance(after.runtime.nowPlaying.advanceAt, gen, false)
        }
      }
      if (launch.ok) {
        orchState().failStreak = 0
      } else {
        scheduleSkipAfterFailure(launch.detail || "No playable stream", gen)
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to start stream"
      logEvent("play", "failed", { show: show.name, episodeLabel, error: message })
      if (!isCurrentGeneration(gen)) return
      await updateStore((store) => {
        store.runtime.lastError = message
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
  })()
}

/**
 * A chosen episode, not yet started. Callers save `store` first and only then
 * call `start()`, so the background player never races the save that records
 * what is playing.
 */
type Played = {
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
  const runtimeMinutes =
    episode.runtimeMinutes ?? show.runtimeMinutes ?? 22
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
    deepLink,
    startedAt: new Date().toISOString(),
    advanceAt,
    poster: show.poster,
    ...(startAtSec > 0 ? { resumedFromSec: Math.floor(startAtSec) } : {}),
  }

  store.runtime.nowPlaying = nowPlaying
  store.runtime.bingeRemaining = bingeRemaining
  store.runtime.lastError = prepared
    ? "Starting stream (prefetched)…"
    : "Starting stream…"
  store.progress[show.id] = episode.id
  pushLaunch(store.runtime, {
    at: nowPlaying.startedAt,
    deepLink,
    showName: show.name,
    episodeLabel: `S${episode.season}E${episode.episode} · ${episode.name}`,
    mock: !!store.policy.mockLaunch,
    ok: true,
    detail: prepared
      ? `Queued — using warm stream ${streamKey(show.imdbId, episode.season, episode.episode)}`
      : "Queued — resolving top stream…",
  })

  if (store.runtime.running) {
    // Rescheduled from the real start time once mpv opens (see playInBackground).
    scheduleAdvance(advanceAt, gen, store.policy.mockLaunch)
    // Prefetch the *next show* hop while this one plays (the slow path).
    scheduleShowPrefetch(store, show.id)
  }

  const mock = store.policy.mockLaunch
  return {
    store,
    gen,
    start: () => playInBackground(show, episode, deepLink, mock, prepared, gen, startAtSec),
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
    s.runtime.running = snap.runtime.running
    s.runtime.startedAt = snap.runtime.startedAt
    s.runtime.nowPlaying = snap.runtime.nowPlaying
    s.runtime.bingeRemaining = snap.runtime.bingeRemaining
    s.runtime.lastError = snap.runtime.lastError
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

async function chooseAndPlay(
  store: AppStore,
  opts?: { forceNewShow?: boolean; resume?: ResumePoint },
): Promise<Played> {
  const state = orchState()
  // Captured before any network wait, so a Stop during episode loading wins.
  const gen = ++state.generation

  const resume = opts?.resume
  const resumeShow = resume && store.shows.find((s) => s.id === resume.showId && s.enabled)
  if (resume && resumeShow) {
    const episodes = await loadEpisodes(resumeShow, store.policy.skipSpecials).catch(() => [])
    const episode =
      episodes.find((e) => e.id === resume.episodeId) ?? {
        id: resume.episodeId,
        season: resume.season,
        episode: resume.episode,
        name: resume.episodeName,
      }
    return playEpisode(
      store,
      resumeShow,
      episode,
      Math.max(0, store.policy.bingeCount - 1),
      null,
      gen,
      resume.positionSec,
    )
  }

  // Prefer a warm show-hop prefetch when we're actually hopping shows.
  if (opts?.forceNewShow || store.runtime.bingeRemaining <= 0) {
    const warm = state.prefetch
    // The shelf may have changed since the prefetch: the show must still be on it and enabled.
    const warmShow = warm && store.shows.find((s) => s.id === warm.show.id && s.enabled)
    if (
      warm?.forceNewShow &&
      warmShow &&
      warm.show.id !== store.runtime.nowPlaying?.showId &&
      Date.now() - warm.at < 50 * 60_000
    ) {
      const slot = takePrefetchFor(warm.show.id, warm.episode.id)
      if (slot) {
        return playEpisode(
          store,
          warmShow,
          slot.episode,
          slot.bingeRemainingAfter,
          slot.prepared,
          gen,
        )
      }
    }
  }

  const target = await pickNextTarget(store, opts)
  if (!target) {
    throw new Error("Add at least one enabled show to the allowlist first.")
  }

  const slot = takePrefetchFor(target.show.id, target.episode.id)
  return playEpisode(
    store,
    target.show,
    target.episode,
    target.bingeRemainingAfter,
    slot?.prepared ?? null,
    gen,
  )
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
  const playback = known ?? (await getPlaybackState().catch(() => null))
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
  return `Start picks up S${resume.season}E${resume.episode} at ${formatClock(resume.positionSec)}`
}

export async function getStatus(): Promise<AppStore> {
  const store = await readStore()
  // Catches a sleep time that passed while the app was restarting.
  if (store.runtime.running && sleepDue(store)) return stopTv({ notice: SLEEP_NOTICE })
  if (store.runtime.running && store.runtime.sleep?.at && !orchState().sleepTimer) {
    armSleepTimer(store.runtime.sleep.at)
  }
  return store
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
    void readStore().then((store) => {
      if (store.runtime.running && store.runtime.sleep?.at === atIso) {
        return stopTv({ notice: SLEEP_NOTICE })
      }
    })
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
  clearTimers()
  orchState().prefetch = null
  orchState().failStreak = 0
  orchState().generation += 1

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
    void setStayAwake(true)
  }
  if (store.runtime.sleep?.at) armSleepTimer(store.runtime.sleep.at)

  // Warm episode lists for the shelf so show hops don't wait on Cinemeta.
  void Promise.all(
    store.shows
      .filter((s) => s.enabled)
      .slice(0, 12)
      .map((s) => loadEpisodes(s, store.policy.skipSpecials).catch(() => [])),
  )

  try {
    const played = await chooseAndPlay(store, { resume })
    // Stop (or another action) may have landed while episodes were loading.
    if (!isCurrentGeneration(played.gen)) return readStore()
    store = await persistPlayback(played)
    played.start()
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to start TV mode"
    store = await updateStore((s) => {
      s.runtime.running = false
      s.runtime.lastError = message
    })
    void setStayAwake(false)
    return store
  }

  return store
}

export async function stopTv(opts?: {
  notice?: string
  /** Playback position when mpv has already closed and can't be asked. */
  stoppedAt?: StopPosition
}): Promise<AppStore> {
  clearTimers()
  clearSleepTimer()
  orchState().prefetch = null
  // Bump first, so a stream that resolves while mpv is asked for its position can't launch.
  orchState().generation += 1
  void setStayAwake(false)
  const resume = await captureResumePoint(opts?.stoppedAt)
  await stopPlayer()
  return updateStore((store) => {
    const wasRunning = store.runtime.running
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
 * The player window was closed by hand (q or the close button). That means
 * stop, not "the episode is over", so TV mode stops and remembers the spot.
 */
export async function playerClosed(stoppedAt?: StopPosition): Promise<AppStore> {
  const store = await readStore()
  if (!store.runtime.running) return store
  return stopTv({ notice: "Stopped because the player was closed", stoppedAt })
}

export async function advance(
  reason: "auto" | "next" | "skip-show" | "ended" = "next",
  opts?: { requireRunning?: boolean },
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
  clearTimers()
  if (!store.runtime.running) {
    store.runtime.running = true
    store.runtime.startedAt = store.runtime.startedAt ?? new Date().toISOString()
    store.runtime.notice = undefined
  }
  try {
    // "ended" follows normal binge rules; skip-show always hops.
    const played = await chooseAndPlay(store, { forceNewShow: reason === "skip-show" })
    if (!isCurrentGeneration(played.gen)) return readStore()
    store = await persistPlayback(played)
    played.start()
    if (store.policy.stayAwake) {
      void setStayAwake(true)
    }
    return store
  } catch (err) {
    const message = err instanceof Error ? err.message : "Advance failed"
    return updateStore((s) => {
      s.runtime.lastError = message
    })
  }
}

export async function replayCurrent(): Promise<AppStore> {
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
  state.generation += 1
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
    state.generation,
  )
  return updateStore((s) => {
    s.runtime.lastError = "Starting stream…"
  })
}
