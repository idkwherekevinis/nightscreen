import { episodesFromMeta, getSeriesMeta } from "@/lib/cinemeta"
import { readStore, updateStore } from "@/lib/store"
import { buildEpisodeDeepLink, launchStremioDeepLink, setStayAwake } from "@/lib/stremio"
import type {
  AllowlistedShow,
  AppStore,
  Episode,
  LaunchLogEntry,
  NowPlaying,
  TvRuntime,
} from "@/lib/types"

type GlobalOrchestrator = {
  timer: ReturnType<typeof setTimeout> | null
  tick: ReturnType<typeof setInterval> | null
}

const globalForOrch = globalThis as typeof globalThis & {
  __nightscreenOrch?: GlobalOrchestrator
}

function orchState(): GlobalOrchestrator {
  if (!globalForOrch.__nightscreenOrch) {
    globalForOrch.__nightscreenOrch = { timer: null, tick: null }
  }
  return globalForOrch.__nightscreenOrch
}

function clearTimers() {
  const state = orchState()
  if (state.timer) clearTimeout(state.timer)
  if (state.tick) clearInterval(state.tick)
  state.timer = null
  state.tick = null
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

async function loadEpisodes(show: AllowlistedShow, skipSpecials: boolean): Promise<Episode[]> {
  const meta = await getSeriesMeta(show.imdbId)
  return episodesFromMeta(meta, { skipSpecials })
}

function scheduleAdvance(advanceAtIso: string) {
  const state = orchState()
  if (state.timer) clearTimeout(state.timer)
  const delay = Math.max(5_000, new Date(advanceAtIso).getTime() - Date.now())
  state.timer = setTimeout(() => {
    void advance("auto").catch(async (err) => {
      await updateStore((store) => {
        store.runtime.lastError =
          err instanceof Error ? err.message : "Auto-advance failed"
      })
    })
  }, delay)
}

async function playEpisode(
  store: AppStore,
  show: AllowlistedShow,
  episode: Episode,
  bingeRemaining: number,
): Promise<AppStore> {
  const deepLink = buildEpisodeDeepLink(show.imdbId, episode.season, episode.episode)
  const runtimeMinutes =
    episode.runtimeMinutes ?? show.runtimeMinutes ?? store.policy.advanceBufferMinutes + 20
  const advanceAt = new Date(
    Date.now() + (runtimeMinutes + store.policy.advanceBufferMinutes) * 60_000,
  ).toISOString()

  const launch = await launchStremioDeepLink(deepLink, {
    mock: store.policy.mockLaunch,
    autoConfirmStream: store.policy.autoConfirmStream,
  })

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
  }

  store.runtime.nowPlaying = nowPlaying
  store.runtime.bingeRemaining = bingeRemaining
  store.runtime.lastError = launch.ok ? undefined : launch.detail
  store.progress[show.id] = episode.id
  pushLaunch(store.runtime, {
    at: nowPlaying.startedAt,
    deepLink,
    showName: show.name,
    episodeLabel: `S${episode.season}E${episode.episode} · ${episode.name}`,
    mock: launch.mock,
    ok: launch.ok,
    detail: launch.detail,
  })

  if (store.runtime.running) {
    scheduleAdvance(advanceAt)
  }

  return store
}

async function chooseAndPlay(
  store: AppStore,
  opts?: { forceNewShow?: boolean },
): Promise<AppStore> {
  const enabled = store.shows.filter((s) => s.enabled)
  if (enabled.length === 0) {
    throw new Error("Add at least one enabled show to the allowlist first.")
  }

  const current = store.runtime.nowPlaying
  let bingeRemaining = store.runtime.bingeRemaining
  let show: AllowlistedShow | null = null

  const stayWithShow =
    !opts?.forceNewShow &&
    current &&
    bingeRemaining > 0 &&
    enabled.some((s) => s.id === current.showId)

  if (stayWithShow) {
    show = enabled.find((s) => s.id === current!.showId) ?? null
  } else {
    show = pickWeightedShow(enabled, opts?.forceNewShow ? current?.showId : undefined)
    bingeRemaining = Math.max(1, store.policy.bingeCount)
  }

  if (!show) {
    throw new Error("No enabled shows available.")
  }

  const episodes = await loadEpisodes(show, store.policy.skipSpecials)
  if (episodes.length === 0) {
    throw new Error(`No episodes found for ${show.name}.`)
  }

  let episode: Episode | null
  if (store.policy.mode === "random-episode" && (!stayWithShow || bingeRemaining === store.policy.bingeCount)) {
    episode = randomEpisode(episodes)
  } else if (store.policy.mode === "random-episode") {
    episode = randomEpisode(episodes)
  } else {
    episode = nextContinueEpisode(episodes, store.progress[show.id])
  }

  if (!episode) {
    throw new Error(`Could not pick an episode for ${show.name}.`)
  }

  return playEpisode(store, show, episode, bingeRemaining - 1)
}

export async function getStatus(): Promise<AppStore> {
  return readStore()
}

export async function startTv(): Promise<AppStore> {
  clearTimers()
  let store = await updateStore((s) => {
    s.runtime.running = true
    s.runtime.startedAt = new Date().toISOString()
    s.runtime.lastError = undefined
    s.runtime.bingeRemaining = 0
    s.runtime.nowPlaying = null
  })

  if (store.policy.stayAwake) {
    await setStayAwake(true)
  }

  try {
    store = await chooseAndPlay(store)
    await updateStore(() => store)
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to start TV mode"
    store = await updateStore((s) => {
      s.runtime.running = false
      s.runtime.lastError = message
    })
    await setStayAwake(false)
    return store
  }

  return store
}

export async function stopTv(): Promise<AppStore> {
  clearTimers()
  await setStayAwake(false)
  return updateStore((store) => {
    store.runtime.running = false
  })
}

export async function advance(reason: "auto" | "next" | "skip-show" = "next"): Promise<AppStore> {
  clearTimers()
  let store = await readStore()
  if (!store.runtime.running && reason === "auto") {
    return store
  }
  if (!store.runtime.running) {
    store.runtime.running = true
    store.runtime.startedAt = store.runtime.startedAt ?? new Date().toISOString()
  }
  try {
    store = await chooseAndPlay(store, { forceNewShow: reason === "skip-show" })
    await updateStore(() => store)
    if (store.policy.stayAwake) {
      await setStayAwake(true)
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
  const launch = await launchStremioDeepLink(np.deepLink, {
    mock: store.policy.mockLaunch,
    autoConfirmStream: store.policy.autoConfirmStream,
  })
  return updateStore((s) => {
    pushLaunch(s.runtime, {
      at: new Date().toISOString(),
      deepLink: np.deepLink,
      showName: np.showName,
      episodeLabel: `S${np.season}E${np.episode} · ${np.episodeName}`,
      mock: launch.mock,
      ok: launch.ok,
      detail: launch.detail,
    })
    if (!launch.ok) s.runtime.lastError = launch.detail
  })
}
