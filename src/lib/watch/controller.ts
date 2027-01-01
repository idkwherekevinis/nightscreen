import { currentSkip, formatClock } from "@/components/player-bar"
import type { Lineup } from "@/lib/lineup-contract"
import type {
  ClientStore,
  HostedStatus,
  PlaybackStatus,
  StreamCommand,
  StreamProbeResponse,
  StreamSubtitle,
} from "@/lib/local-api-contract"
import type { PlaybackState } from "@/lib/mpv-ipc"
import type { AppStore } from "@/lib/types"
import { ApiFailure, Locked, Unreachable, reportClosed, watchApi } from "@/lib/watch/api"
import { capabilities, createEngine, type Engine } from "@/lib/watch/engine"
import { canSeek, clampSeek } from "@/lib/watch/seek"
import {
  STALE_AFTER_MS,
  heartbeatFor,
  initialModel,
  ownDevice,
  reduce,
  type Event,
  type FailureCode,
  type Model,
  type Session,
} from "@/lib/watch/state"
import { plainVersion, showSubtitles } from "@/lib/watch/subtitles"
import { pickAudio, pickSubtitle } from "@/lib/watch/tracks"

const VOLUME_KEY = "nightscreen.volume"
const HINT_MS = 4000
const SUBTITLE_FAILED_MS = 4000

export type WatchSnapshot = {
  model: Model
  store: HostedStatus | null
  probe: StreamProbeResponse | null
  subtitleId: string | null
  /** A styled track on its way in, or one that just fell back to plain text. */
  subtitleLoad: "loading" | "failed" | null
  audioId: string | null
  position: number
  duration: number | null
  paused: boolean
  /** Out of data: the picture stands still until more arrives. */
  waiting: boolean
  volume: number
  muted: boolean
  /** False where the page can't change the volume (iPhone). */
  volumeSettable: boolean
  /** Where Peak's own player is, while nothing plays here. */
  peek: PlaybackState | null
  lineup: Lineup | null
  notice: string | null
  hint: string | null
}

const initialSnapshot: WatchSnapshot = {
  model: initialModel,
  store: null,
  probe: null,
  subtitleId: null,
  subtitleLoad: null,
  audioId: null,
  position: 0,
  duration: null,
  paused: true,
  waiting: false,
  volume: 100,
  muted: false,
  volumeSettable: true,
  peek: null,
  lineup: null,
  notice: null,
  hint: null,
}

const FAILURE_CODES: Record<FailureCode, true> = {
  probe_failed: true,
  hls_failed: true,
  stream_server_down: true,
  no_launch: true,
  stale_launch: true,
  unsupported: true,
  prepare_timeout: true,
  media_error: true,
}

function failureCode(err: unknown): FailureCode {
  const code = err instanceof ApiFailure ? err.code : undefined
  return code && code in FAILURE_CODES ? (code as FailureCode) : "probe_failed"
}

const ignore = () => undefined

/** Everything /watch does that isn't drawing: one per page, outside React's render. */
export function createWatchController() {
  let snapshot = initialSnapshot
  const listeners = new Set<() => void>()
  let video: HTMLVideoElement | null = null
  let engine: Engine | null = null
  let disposeSubtitles = () => {}
  /** A styled track that isn't ready yet: the one before it stays on screen. */
  let disposeIncoming = () => {}
  let subtitleTimer: ReturnType<typeof setTimeout> | undefined
  /** Bumped whenever an older async step must no longer apply. */
  let attempt = 0
  /** Bumped when the session changes: a poll sent before that describes the world before it. */
  let revision = 0
  let lastBeatAt = 0
  let lastSeq = 0
  /** Taking over once Peak has started the episode after this one. */
  let pendingTake: { previous: string | undefined } | null = null
  /** The live position for a browser-to-browser take, where the probe's is stale. */
  let liveStart: number | null = null
  let hintTimer: ReturnType<typeof setTimeout> | undefined

  function publish(patch: Partial<WatchSnapshot>) {
    snapshot = { ...snapshot, ...patch }
    listeners.forEach((listener) => listener())
  }

  const device = () => ownDevice(navigator.userAgent, navigator.maxTouchPoints)
  const session = () => snapshot.model.session
  const nowPlaying = () => snapshot.store?.runtime.nowPlaying ?? null

  function dispatch(event: Event) {
    const before = snapshot.model
    const model = reduce(before, event)
    if (model.session !== before.session) revision++
    publish({ model })
    if (model.link === "lost" && before.link !== "lost") video?.pause()
    react(before.session, model.session)
  }

  function react(before: Session, after: Session) {
    if (after === before) return
    if (after.kind === "none") {
      if (before.kind === "none") return
      attempt++
      pendingTake = null
      stopMedia()
      return
    }
    const beforeLaunch = before.kind === "none" ? null : before.launchId
    if (after.kind === "starting") {
      const justAcked = before.kind === "starting" && !before.acked
      if (after.acked && after.launchId && !after.prepared && (justAcked || after.launchId !== beforeLaunch)) {
        void prepare(after.launchId)
      } else if (after.acked && after.launchId === null && beforeLaunch !== null) {
        attempt++
        stopMedia()
      }
      return
    }
    if (after.kind === "failed" && before.kind !== "failed") {
      attempt++
      pendingTake = null
      stopMedia()
      // While held, reporting it would make Peak skip ahead by itself.
      if (!after.held && after.launchId) {
        void watchApi.report({ action: "failed", launchId: after.launchId }).catch(ignore)
      }
    }
  }

  function stopMedia() {
    dropIncoming()
    disposeSubtitles()
    disposeSubtitles = () => {}
    engine?.detach()
    publish({
      probe: null,
      subtitleId: null,
      audioId: null,
      paused: true,
      waiting: false,
      position: 0,
      duration: null,
      hint: null,
    })
  }

  function applyStatus(status: PlaybackStatus) {
    dispatch({
      type: "status",
      status,
      device: device(),
      running: snapshot.store?.runtime.running ?? null,
      sinceLastBeatMs: lastBeatAt ? Date.now() - lastBeatAt : 0,
    })
  }

  async function refresh() {
    const sent = revision
    let store: HostedStatus
    try {
      store = await watchApi.status()
    } catch (err) {
      if (!(err instanceof Locked)) dispatch({ type: "poll_failed" })
      return
    }
    publish({ store })
    if (sent === revision) applyStatus(store.playback)
    const np = store.runtime.nowPlaying
    if (pendingTake && store.runtime.running && np?.playerStarted && np.launchId !== pendingTake.previous) {
      pendingTake = null
      const mine = attempt
      await claim(mine).catch((err) => fail(mine, err))
    }
  }

  async function claim(mine: number, live: number | null = null) {
    const status = await watchApi.setTarget("browser", device())
    if (mine !== attempt) {
      // Cancelled while the request was out.
      if (session().kind === "none") await watchApi.setTarget("mpv").catch(ignore)
      return
    }
    lastBeatAt = 0
    liveStart = live
    dispatch({ type: "acked", status, startAtSec: live })
  }

  /** Runs inside the tap: WebKit lets an element whose load() ran there play later. */
  function take() {
    if (!video) return
    const mine = ++attempt
    pendingTake = null
    stopMedia()
    video.load()
    publish({ notice: null })
    const server = snapshot.model.server
    dispatch({ type: "take", launchId: server?.launchId ?? null })
    void (async () => {
      const running = !!snapshot.store?.runtime.running
      if (server?.target === "browser") {
        const live = (await watchApi.player()).playback?.position ?? null
        await claim(mine, live)
        if (!running && mine === attempt) await startTv(mine)
        return
      }
      if (running && nowPlaying()?.playerStarted) return claim(mine)
      pendingTake = { previous: nowPlaying()?.launchId }
      if (!running) await startTv(mine)
    })().catch((err) => fail(mine, err))
  }

  /** "Nothing on is turned on" is Peak's answer, not a stream failure. */
  async function startTv(mine: number) {
    try {
      await watchApi.tv({ action: "start" })
    } catch (err) {
      if (!(err instanceof ApiFailure) || mine !== attempt) throw err
      dispatch({ type: "released" })
      publish({ notice: err.message })
    }
  }

  function fail(mine: number, err: unknown) {
    if (mine !== attempt || err instanceof Locked) return
    if (err instanceof Unreachable) dispatch({ type: "poll_failed" })
    dispatch({ type: "failed", code: failureCode(err) })
  }

  async function prepare(launchId: string) {
    if (!video) return
    const mine = ++attempt
    stopMedia()
    try {
      const scope = window as typeof window & { ManagedMediaSource?: typeof MediaSource }
      const probe = await watchApi.probe({
        launchId,
        ...capabilities({ video, mediaSource: scope.ManagedMediaSource ?? scope.MediaSource, vendor: navigator.vendor }),
      })
      if (mine !== attempt) return
      const startAt = liveStart ?? probe.startAtSec
      liveStart = null
      dispatch({ type: "prepared", launchId, mode: probe.mode, startAtSec: startAt })
      // Commands queued for whoever held this launch before us aren't ours.
      const queued = await watchApi.commands(launchId, 0).catch(() => null)
      lastSeq = queued?.commands.at(-1)?.seq ?? lastSeq
      if (mine !== attempt) return
      void beat()
      await load(mine, probe, startAt, null)
    } catch (err) {
      // The launch moved on under us: the next status says to what.
      if (mine === attempt && err instanceof ApiFailure && err.code === "stale_launch") await refresh()
      fail(mine, err)
    }
  }

  /** `chosenAudio` is set after an audio restart, which happens at most once. */
  async function load(mine: number, probe: StreamProbeResponse, startAt: number, chosenAudio: string | null) {
    if (!video || !engine) return
    const policy = snapshot.store?.policy
    const wanted = policy ? pickAudio(probe.audioTracks, policy) : null
    const audioId = chosenAudio ?? wanted?.id ?? probe.audioTracks.find((t) => t.default)?.id ?? null
    const subtitle = policy ? pickSubtitle(probe.subtitles, policy) : null
    publish({ probe, audioId })
    showSubtitle(probe, subtitle?.id ?? null)
    await engine.attach({
      probe,
      startAt,
      audioId: probe.mode === "hls" ? audioId : null,
      onAudioUnavailable: () => {
        if (!chosenAudio && wanted && !wanted.default && mine === attempt) void restartAudio(wanted.id)
      },
      onFatal: () => {
        if (mine === attempt) dispatch({ type: "failed", code: "media_error" })
      },
      onSettled: playable,
    })
    if (mine === attempt) play()
  }

  function play() {
    video?.play().catch((err: unknown) => {
      if (err instanceof Error && err.name === "NotAllowedError") dispatch({ type: "blocked" })
    })
  }

  function playable() {
    const now = session()
    if (now.kind !== "starting" || !now.prepared) return
    if (!video || video.paused || video.readyState < 3 || !engine?.settled()) return
    publish({ waiting: false })
    lastBeatAt = Date.now()
    dispatch({ type: "playing" })
    void beat()
  }

  function videoState() {
    return {
      position: video?.currentTime ?? 0,
      duration: video && Number.isFinite(video.duration) ? video.duration : null,
      paused: video?.paused ?? true,
      waiting: snapshot.waiting,
      volume: snapshot.muted ? 0 : snapshot.volume,
    }
  }

  async function beat() {
    const now = session()
    if (!heartbeatFor(now, videoState())) return
    // Slept: find out who holds playback before claiming to.
    if (now.kind === "watching" && lastBeatAt && Date.now() - lastBeatAt > STALE_AFTER_MS) await refresh()
    const report = heartbeatFor(session(), videoState())
    if (!report) return
    try {
      await watchApi.report(report)
      lastBeatAt = Date.now()
    } catch (err) {
      if (err instanceof ApiFailure && err.status === 409) await refresh()
    }
  }

  async function restartAudio(audioId: string) {
    const now = session()
    if ((now.kind !== "watching" && now.kind !== "starting") || !now.launchId || !video) return
    const launchId = now.launchId
    const position = now.kind === "watching" ? video.currentTime : (now.startAtSec ?? 0)
    // The server restarts from the last position it heard.
    await beat()
    const mine = ++attempt
    video.pause()
    dispatch({ type: "restarting", startAtSec: position })
    try {
      const probe = await watchApi.audio(launchId, audioId)
      if (mine !== attempt) return
      stopMedia()
      dispatch({ type: "prepared", launchId, mode: probe.mode, startAtSec: probe.startAtSec })
      await load(mine, probe, probe.startAtSec, audioId)
    } catch (err) {
      fail(mine, err)
    }
  }

  function chooseAudio(id: string) {
    if (id === snapshot.audioId) return
    if (engine?.selectAudio(id)) publish({ audioId: id })
    else if (snapshot.probe?.mode === "hls") void restartAudio(id)
  }

  function canSwitchAudio(): boolean {
    const probe = snapshot.probe
    const list = (video as (HTMLVideoElement & { audioTracks?: { length: number } }) | null)?.audioTracks
    return !!probe && (probe.mode === "hls" || list?.length === probe.audioTracks.length)
  }

  function dropIncoming() {
    clearTimeout(subtitleTimer)
    disposeIncoming()
    disposeIncoming = () => {}
    publish({ subtitleLoad: null })
  }

  function showSubtitle(probe: StreamProbeResponse, id: string | null) {
    dropIncoming()
    const track = probe.subtitles.find((t) => t.id === id)
    publish({ subtitleId: track?.id ?? null, notice: null })
    const onError = (notice: string) => publish({ notice })
    const showNow = (plain: StreamSubtitle | undefined) => {
      disposeSubtitles()
      disposeSubtitles = video && plain ? showSubtitles(video, plain, probe.fonts, { onError }) : () => {}
    }
    if (!video || track?.format !== "ass") return showNow(track)

    publish({ subtitleLoad: "loading" })
    const dispose = showSubtitles(video, track, probe.fonts, {
      onReady: () => {
        disposeSubtitles()
        disposeSubtitles = dispose
        disposeIncoming = () => {}
        publish({ subtitleLoad: null })
      },
      onError: (notice) => {
        disposeIncoming = () => {}
        publish({ subtitleLoad: "failed" })
        subtitleTimer = setTimeout(() => publish({ subtitleLoad: null }), SUBTITLE_FAILED_MS)
        const plain = plainVersion(track)
        if (plain) showNow(plain)
        else onError(notice)
      },
    })
    disposeIncoming = dispose
  }

  function moveOn() {
    if (!video) return
    const now = session()
    const onError = (err: unknown) => {
      if (!(err instanceof Locked)) dispatch({ type: "failed", code: "no_launch" })
    }
    if (now.kind === "failed" && !now.held) {
      // Not ours yet: Peak moves on, then we take the new episode.
      attempt++
      video.load()
      const previous = nowPlaying()?.launchId
      dispatch({ type: "take", launchId: null })
      pendingTake = { previous }
      void watchApi.tv({ action: "next" }).catch(onError)
      return
    }
    if (now.kind === "failed" && now.launchId) {
      // Failed rather than next: the episode stays out of watched.
      video.load()
      const report = { action: "failed", launchId: now.launchId } as const
      dispatch({ type: "waiting_for_launch" })
      void watchApi.report(report).catch(onError)
      return
    }
    dispatch({ type: "waiting_for_launch" })
    void watchApi.tv({ action: "next" }).catch(onError)
  }

  function ended() {
    const now = session()
    if (now.kind !== "watching") return
    dispatch({ type: "waiting_for_launch" })
    void watchApi.report({ action: "ended", launchId: now.launchId }).catch(ignore)
  }

  async function cancel() {
    const now = session()
    const position = now.kind === "starting" ? (now.startAtSec ?? undefined) : undefined
    attempt++
    pendingTake = null
    dispatch({ type: "released" })
    if (now.kind === "starting" && now.held && now.launchId) {
      await watchApi.report({ action: "closed", launchId: now.launchId, position }).catch(ignore)
    } else {
      await watchApi.setTarget("mpv").catch(ignore)
    }
  }

  function seekTo(target: number) {
    const now = session()
    const { probe, model } = snapshot
    if (!video || now.kind !== "watching" || !probe) return
    const live = model.server?.launchId === now.launchId ? model.server.browser : undefined
    const ranges = live ? live.readyRanges : probe.readyRanges
    if (!canSeek(live ? live.seekable : probe.seekable, ranges)) return
    const end = Number.isFinite(video.duration) ? video.duration : Infinity
    const { time, clamped } = clampSeek(Math.max(0, Math.min(end, target)), ranges)
    video.currentTime = time
    publish({ position: time })
    if (!clamped) return
    clearTimeout(hintTimer)
    publish({ hint: `Only the lighter part is ready. Moved to ${formatClock(time)}.` })
    hintTimer = setTimeout(() => publish({ hint: null }), HINT_MS)
  }

  function setVolume(volume: number, muted = false) {
    const clean = Math.round(Math.max(0, Math.min(100, volume)))
    if (video) {
      video.volume = clean / 100
      video.muted = muted
    }
    publish({ volume: clean, muted })
    try {
      localStorage.setItem(VOLUME_KEY, String(clean))
    } catch {
      // Private browsing: the volume lasts as long as the page.
    }
  }

  function togglePlay() {
    if (!video) return
    if (video.paused) play()
    else video.pause()
  }

  function run(command: StreamCommand) {
    if (!video) return
    const value = command.value ?? 0
    if (command.action === "pause") video.pause()
    else if (command.action === "play") play()
    else if (command.action === "seek") seekTo(video.currentTime + value)
    else if (command.action === "volume") setVolume(snapshot.volume + value)
    else {
      const skip = currentSkip(nowPlaying()?.skips, video.currentTime)
      if (skip) seekTo(skip.range.end)
    }
  }

  async function pollCommands() {
    const now = session()
    if (now.kind !== "watching") return
    const { commands } = await watchApi.commands(now.launchId, lastSeq)
    for (const command of commands) {
      if (command.seq <= lastSeq) continue
      lastSeq = command.seq
      run(command)
    }
  }

  function pageHidden() {
    const now = session()
    if (now.kind === "none") return
    if (now.launchId && (now.kind !== "failed" || now.held)) {
      const position =
        now.kind === "watching" ? video?.currentTime : now.kind === "starting" ? (now.startAtSec ?? undefined) : undefined
      const duration = videoState().duration
      reportClosed({
        action: "closed",
        launchId: now.launchId,
        ...(position !== undefined ? { position } : {}),
        ...(duration !== null ? { duration } : {}),
      })
    }
    dispatch({ type: "released" })
  }

  function setVideo(element: HTMLVideoElement | null) {
    if (!element) return
    video = element
    engine = createEngine(element)

    const was = element.volume
    element.volume = 0.5
    const volumeSettable = element.volume === 0.5
    element.volume = was
    let saved: string | null = null
    try {
      saved = localStorage.getItem(VOLUME_KEY)
    } catch {
      // Storage off: start at full volume.
    }
    const volume = saved !== null && Number.isFinite(Number(saved)) ? Math.max(0, Math.min(100, Number(saved))) : 100
    if (volumeSettable) element.volume = volume / 100
    publish({ volume, volumeSettable, muted: element.muted })

    const time = () =>
      publish({ position: element.currentTime, duration: videoState().duration, paused: element.paused })
    const handlers: Record<string, () => void> = {
      timeupdate: time,
      durationchange: time,
      play: time,
      pause: () => {
        time()
        void beat()
      },
      playing: () => {
        publish({ waiting: false })
        time()
        if (session().kind === "starting") playable()
        else void beat()
      },
      seeked: () => {
        time()
        void beat()
      },
      waiting: () => {
        publish({ waiting: true })
      },
      canplay: () => {
        publish({ waiting: false })
      },
      ended,
    }
    for (const [type, handler] of Object.entries(handlers)) element.addEventListener(type, handler)

    return () => {
      for (const [type, handler] of Object.entries(handlers)) element.removeEventListener(type, handler)
      attempt++
      stopMedia()
      video = null
      engine = null
    }
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    getSnapshot: () => snapshot,
    getInitialSnapshot: () => initialSnapshot,
    setVideo,
    refresh,
    applyStatus,
    beat,
    pollCommands,
    pageHidden,
    timedOut: (code: "prepare_timeout" | "no_launch") => dispatch({ type: "failed", code }),
    take,
    cancel,
    next: moveOn,
    togglePlay,
    seekTo,
    seekBy: (delta: number) => seekTo((video?.currentTime ?? 0) + delta),
    setVolume,
    toggleMute: () => setVolume(snapshot.volume, !snapshot.muted),
    chooseAudio,
    canSwitchAudio,
    chooseSubtitle: (id: string | null) => {
      if (snapshot.probe) showSubtitle(snapshot.probe, id)
    },
    setPeek: (peek: PlaybackState | null) => publish({ peek }),
    setLineup: (lineup: Lineup | null) => publish({ lineup }),
    /** From the sidebar and the channel select, which answer with the store alone. */
    setStore: (next: AppStore) => {
      if (snapshot.store) publish({ store: { ...snapshot.store, ...(next as ClientStore) } })
    },
  }
}

export type WatchController = ReturnType<typeof createWatchController>
