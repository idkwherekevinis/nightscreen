"use client"

import { useCallback, useEffect, useRef, useState, type RefObject } from "react"
import { Play } from "lucide-react"
import { PlayerControls } from "@/components/watch/player-controls"
import { TrackMenu, type Menu } from "@/components/watch/track-menu"
import { useWatch } from "@/components/watch/use-watch"
import { FROM_KEY } from "@/components/watch/watch-link"
import { WatchSidebar } from "@/components/watch/watch-sidebar"
import {
  ChannelSelect,
  Elsewhere,
  Failed,
  Header,
  Idle,
  Info,
  Offline,
  Prompt,
  Stall,
  StartDetail,
  UpNext,
  type Playing,
} from "@/components/watch/watch-views"
import { activeChannel, channelLabel, enabledInChannel } from "@/lib/channels"
import { nextLabel } from "@/lib/labels"
import { watchApi } from "@/lib/watch/api"
import { SERVER, viewOf } from "@/lib/watch/state"
import { upNextRows } from "@/lib/watch/tracks"

const HIDE_CONTROLS_MS = 3000

type FullscreenElement = HTMLDivElement & { webkitRequestFullscreen?: () => void }
type FullscreenDocument = Document & { webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => void }

/** Element fullscreen where there is one; on iPhone the stage fills the window itself. */
function useFullscreen(stage: RefObject<HTMLDivElement | null>) {
  const [mode, setMode] = useState<"off" | "element" | "fill">("off")

  const exit = useCallback(() => {
    const doc = document as FullscreenDocument
    if (doc.fullscreenElement) void doc.exitFullscreen()
    else if (doc.webkitFullscreenElement) doc.webkitExitFullscreen?.()
    setMode("off")
  }, [])

  function enter() {
    const el = stage.current as FullscreenElement | null
    if (!el) return
    if (el.requestFullscreen) {
      setMode("element")
      void el.requestFullscreen().catch(() => setMode("fill"))
    } else if (el.webkitRequestFullscreen) {
      setMode("element")
      el.webkitRequestFullscreen()
    } else setMode("fill")
  }

  useEffect(() => {
    const changed = () => {
      const doc = document as FullscreenDocument
      if (!doc.fullscreenElement && !doc.webkitFullscreenElement) setMode((m) => (m === "element" ? "off" : m))
    }
    document.addEventListener("fullscreenchange", changed)
    document.addEventListener("webkitfullscreenchange", changed)
    return () => {
      document.removeEventListener("fullscreenchange", changed)
      document.removeEventListener("webkitfullscreenchange", changed)
    }
  }, [])

  useEffect(() => {
    if (mode !== "fill") return
    const previous = document.body.style.overflow
    document.body.style.overflow = "hidden"
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) setMode("off")
    }
    window.addEventListener("keydown", onKey)
    return () => {
      document.body.style.overflow = previous
      window.removeEventListener("keydown", onKey)
    }
  }, [mode])

  return { mode, enter, exit }
}

/** In fullscreen the controls go away after a few seconds, while playing. */
function useIdle(active: boolean) {
  const [idle, setIdle] = useState(false)
  const [touched, setTouched] = useState(0)
  useEffect(() => {
    if (!active) return
    const timer = setTimeout(() => setIdle(true), HIDE_CONTROLS_MS)
    return () => clearTimeout(timer)
  }, [active, touched])
  const wake = useCallback(() => {
    setIdle(false)
    setTouched((n) => n + 1)
  }, [])
  // A key brings the controls back wherever the focus is.
  useEffect(() => {
    if (!active) return
    window.addEventListener("keydown", wake)
    return () => window.removeEventListener("keydown", wake)
  }, [active, wake])
  return { idle: active && idle, wake }
}

function registerOfflineShell() {
  if (process.env.NODE_ENV !== "production" || !window.isSecureContext || !("serviceWorker" in navigator)) return
  void navigator.serviceWorker.register("/watch-sw.js", { scope: "/watch" }).catch(() => undefined)
}

export function Watch() {
  const watch = useWatch()
  const { controller, model, store, probe, peek, lineup } = watch
  const stage = useRef<HTMLDivElement>(null)
  const fullscreen = useFullscreen(stage)
  const [menu, setMenu] = useState<Menu | null>(null)
  const [sideError, setSideError] = useState<string | null>(null)

  useEffect(registerOfflineShell, [])

  // Passed on its own: a method used as `ref` would mark the whole controller as one.
  const video = useCallback((element: HTMLVideoElement | null) => controller.setVideo(element), [controller])

  const np = store?.runtime.nowPlaying ?? null
  const show = np ? store?.shows.find((s) => s.id === np.showId) : undefined
  const playing: Playing | null = np ? { np, show } : null
  const view = viewOf(model, { running: !!store?.runtime.running, hasEpisode: !!np })
  const session = model.session
  const showStage = view.kind === "starting" || view.kind === "watching"
  const full = showStage && fullscreen.mode !== "off"
  const openMenu = view.kind === "watching" ? menu : null
  const controlsIdle = useIdle(full && !watch.paused && !openMenu)

  // Leaving the player leaves fullscreen with it.
  const { mode, exit } = fullscreen
  useEffect(() => {
    if (!showStage && mode !== "off") exit()
  }, [showStage, mode, exit])

  const rows = store ? upNextRows(lineup, np, store.shows) : []
  const minutes = show?.runtimeMinutes ?? null
  const duration = watch.duration ?? peek?.duration ?? (minutes ? minutes * 60 : null)
  const skipLabel = nextLabel(show)
  const startAt = session.kind === "starting" ? session.startAtSec : null
  const streamMode = session.kind === "starting" ? session.mode : null

  function switchChannel(channelId: string | null, now: boolean) {
    void watchApi
      .tv({ action: "channel", channelId, now })
      .then(() => controller.refresh())
      .catch((err: unknown) => setSideError(err instanceof Error ? err.message : "Couldn’t switch channels."))
  }

  function cancel() {
    void controller.cancel()
    let cameFromApp = false
    try {
      cameFromApp = sessionStorage.getItem(FROM_KEY) !== null
    } catch {
      // Storage off: stay.
    }
    if (cameFromApp && window.history.length > 1) window.history.back()
  }

  const controls = (overlay: boolean) => (
    <PlayerControls
      watch={watch}
      duration={duration}
      nextLabel={skipLabel}
      fullscreen={full}
      onFullscreen={full ? fullscreen.exit : fullscreen.enter}
      onMenu={setMenu}
      className={overlay ? `w-overlay${controlsIdle.idle ? " w-idle" : ""}` : ""}
    />
  )
  const trackMenu = openMenu ? <TrackMenu kind={openMenu} watch={watch} onClose={() => setMenu(null)} /> : null
  const problem = watch.notice ?? sideError

  return (
    <div className="w-root">
      <WatchSidebar store={store} onStore={controller.setStore} onError={setSideError} />
      <main className="w-mainpage">
        <Header link={model.link} />
        {view.kind === "offline" ? (
          <div className="w-center">
            <Offline onRetry={() => void controller.refresh()} />
          </div>
        ) : null}
        <div className={`w-layout${view.kind === "offline" ? " w-gone" : ""}`}>
          <div className="w-left">
            <div
              ref={stage}
              className={`w-video w-stage${showStage ? "" : " w-gone"}${full && fullscreen.mode === "fill" ? " w-fill" : ""}${controlsIdle.idle ? " w-nocursor" : ""}`}
              onPointerMove={controlsIdle.wake}
              onPointerDown={controlsIdle.wake}
            >
              <div className="w-screenbox">
                <video ref={video} playsInline preload="auto" />
              </div>
              {session.kind === "starting" && view.kind === "starting" ? (
                session.blocked ? (
                  <button type="button" className="w-bigplay" onClick={controller.togglePlay}>
                    <span className="ns-key ns-key-hl">
                      <Play aria-hidden />
                    </span>
                    <span className="sr-only">Play</span>
                  </button>
                ) : (
                  <div className="w-preparing" role="status" aria-live="polite">
                    <div className="w-spinner" aria-hidden />
                    <div>
                      <h2>{streamMode === "hls" ? `Preparing on ${SERVER}…` : `Loading from ${SERVER}…`}</h2>
                      <p>
                        {streamMode === "hls" ? "Converting this episode for your browser." : "Getting this episode ready."}
                      </p>
                    </div>
                  </div>
                )
              ) : null}
              {view.kind === "watching" && watch.waiting && !watch.paused ? <Stall /> : null}
              {view.kind === "watching" && watch.subtitleLoad ? (
                <p className="w-sub-pill" role="status">
                  {watch.subtitleLoad === "loading" ? "loading subtitles" : "couldn’t load styled subs"}
                </p>
              ) : null}
              {full ? controls(true) : null}
              {full ? trackMenu : null}
            </div>

            {showStage && store && playing ? (
              <Info
                kicker={view.kind === "starting" ? "Starting" : "Now playing"}
                playing={playing}
                minutes={probe && watch.duration ? Math.round(watch.duration / 60) : minutes}
                store={store}
                onChannel={switchChannel}
              />
            ) : null}
            {view.kind === "starting" ? (
              <StartDetail
                position={startAt}
                duration={duration}
                nextLabel={skipLabel}
                onCancel={cancel}
                onNext={controller.next}
              />
            ) : null}
            {view.kind === "watching" && !full ? controls(false) : null}
            {full ? null : trackMenu}

            {view.kind === "connecting" ? (
              <div className="w-video w-preparing w-plainbox" role="status">
                <div className="w-spinner" aria-hidden />
                <span className="sr-only">Connecting to {SERVER}</span>
              </div>
            ) : null}
            {view.kind === "prompt" && playing && store ? (
              <>
                <Prompt
                  playing={playing}
                  position={peek?.position ?? null}
                  duration={peek?.duration ?? null}
                  onTake={controller.take}
                />
                <ChannelSelect store={store} show={show} onChannel={switchChannel} />
              </>
            ) : null}
            {view.kind === "idle" && store ? (
              <>
                <Idle
                  channel={channelLabel(activeChannel(store))}
                  canPlay={enabledInChannel(store, activeChannel(store)) > 0}
                  onPlay={controller.take}
                />
                <ChannelSelect store={store} show={undefined} onChannel={switchChannel} />
              </>
            ) : null}
            {view.kind === "elsewhere" ? (
              <Elsewhere playing={playing} device={view.device} onTake={controller.take} />
            ) : null}
            {view.kind === "failed" && session.kind === "failed" ? (
              <>
                <Failed
                  playing={playing}
                  code={session.code}
                  next={rows[0]}
                  onSkip={controller.next}
                  onRetry={controller.take}
                />
                {store ? <ChannelSelect store={store} show={show} onChannel={switchChannel} /> : null}
              </>
            ) : null}
            {problem ? (
              <p className="w-muted w-small" role="status">
                {problem}
              </p>
            ) : null}
          </div>
          <aside className="w-right">
            <UpNext rows={rows} />
            {view.kind === "watching" ? (
              <p className="w-history w-desktop-only">Watch history and shelf are saved to {SERVER}.</p>
            ) : null}
          </aside>
        </div>
      </main>
    </div>
  )
}

