"use client"

import { useRef, useState, type TransitionStartFunction } from "react"
import { LoaderCircle, Monitor, Play, Plus, RotateCcw, Shuffle, SkipForward, Square, Wrench } from "lucide-react"
import { Button } from "@/components/ui/button"
import { NotThisOne } from "@/components/not-this-one"
import { PlayerBar } from "@/components/player-bar"
import { PosterArt } from "@/components/poster-art"
import { usePaused } from "@/components/session"
import { WatchLink } from "@/components/watch/watch-link"
import { SleepTimer } from "@/components/sleep-timer"
import { usePoll } from "@/hooks/use-poll"
import { channelLabel } from "@/lib/channels"
import { nextLabel } from "@/lib/labels"
import { enter, useOnChange } from "@/lib/motion"
import { effectiveOrder } from "@/lib/show-settings"
import { standby } from "@/lib/standby"
import { SERVER } from "@/lib/watch/state"
import type { AppStore, Channel } from "@/lib/types"

/**
 * What is on now: the poster, the title and its controls, then the strip of
 * what happens next. Off air it is the channel and how to start it. When the playing title changes, the poster and title
 * rise in one after the other and the strip slides over.
 */
export function Hero({
  store,
  channel,
  enabledCount,
  pending,
  startTransition,
  onAction,
  onStore,
  onRefresh,
  onError,
  setupFailures,
  onFinishSetup,
  onAddTitles,
  watchHere = false,
  watchingOn = null,
  onTakeBack,
}: {
  store: AppStore
  channel: Channel | null
  enabledCount: number
  setupFailures: number
  onFinishSetup: () => void
  onAddTitles: () => void
  pending: boolean
  startTransition: TransitionStartFunction
  onAction: (action: string) => void
  onStore: (store: AppStore) => void
  onRefresh: () => Promise<void>
  onError: (message: string) => void
  /** Offer playing the channel in this browser (not on the hosted site). */
  watchHere?: boolean
  /** The device that holds playback, when a browser took it. */
  watchingOn?: string | null
  onTakeBack?: () => void
}) {
  const np = store.runtime.nowPlaying
  const npShow = np ? store.shows.find((s) => s.id === np.showId) : undefined
  const isFilm = npShow?.kind === "movie"
  // Only worth saying when it isn't the usual shuffle.
  const inOrder = !!npShow && !isFilm && effectiveOrder(npShow, store.policy) === "inOrder"
  const onAir = store.runtime.running
  const mock = store.policy.mockLaunch

  const poster = useRef<HTMLDivElement>(null)
  const text = useRef<HTMLDivElement>(null)
  const strip = useRef<HTMLUListElement>(null)
  useOnChange(np ? `${np.showId}:${np.episodeId}` : "", () => {
    enter(poster.current, { y: 20 })
    enter(text.current, { y: 20, delay: 70 })
    enter(strip.current, { x: 28, delay: 140 })
  })

  const nextUp = np
    ? [
        <>
          Next in <Countdown at={np.advanceAt} />
        </>,
        store.runtime.bingeRemaining > 0
          ? `${store.runtime.bingeRemaining} more before a new show`
          : "A new show is next",
        ...(channel ? [`From ${channelLabel(channel)}`] : []),
      ]
    : []

  if (!onAir || !np) {
    return (
      <Standby
        store={store}
        channel={channel}
        enabledCount={enabledCount}
        setupFailures={setupFailures}
        starting={onAir}
        pending={pending}
        onAction={onAction}
        onFinishSetup={onFinishSetup}
        onAddTitles={onAddTitles}
      />
    )
  }

  return (
    <div>
      <section aria-label="Now playing" className="mx-auto grid max-w-4xl items-center gap-8 sm:grid-cols-[minmax(0,220px)_minmax(0,1fr)] sm:gap-12">
        <div ref={poster} className="ns-poster ns-hero-poster relative mx-auto aspect-[2/3] w-full max-w-[220px]">
          <PosterArt src={np.poster} name={np.showName} sizes="220px" priority textClass="text-6xl" />
        </div>
        <div ref={text} className="min-w-0 space-y-5">
          <div>
            <span className="ns-tag-now">{watchingOn ? "Current episode" : "Now playing"}</span>
            <h2 className="font-display mt-5 break-words text-4xl leading-[1.05] md:text-6xl">{np.showName}</h2>
            <p className="mt-3 break-words text-xl font-light">
              {np.label}
              {isFilm ? null : ` · ${np.episodeName}`}
              {inOrder ? <span className="text-[var(--ns-moss-text)]"> · in order</span> : null}
            </p>
          </div>
          {watchHere && !watchingOn ? (
            <WatchLink className="ns-key ns-key-hl h-12 w-full gap-2 text-base sm:hidden [&_svg]:size-4" />
          ) : null}
          {watchingOn ? (
            <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-3 rounded-[1.25rem] border border-[var(--ns-line)] bg-[var(--ns-panel)] px-5 py-4">
              <div className="min-w-0">
                <h3 className="text-xl font-medium">Watching on {watchingOn}</h3>
                <p className="mt-1.5 text-sm text-[var(--ns-muted)]">
                  {SERVER} is serving the channel to your {watchingOn}.
                </p>
              </div>
              <button
                type="button"
                className="ns-key ns-key-hl min-h-11 gap-2 px-5 text-sm [&_svg]:size-4"
                disabled={pending}
                onClick={onTakeBack}
              >
                <Monitor aria-hidden />
                Take it back
              </button>
            </div>
          ) : (
            <PlayerBar
              key={`${np.episodeId}-${np.startedAt}`}
              active={onAir}
              mock={mock}
              skips={np.skips}
              onError={onError}
            />
          )}
          <SleepTimer sleep={store.runtime.sleep} running={onAir} onStore={onStore} onError={onError} />
        </div>
      </section>

      {watchingOn ? null : (
        <div className="mt-8 flex flex-wrap justify-center gap-2">
          {watchHere ? (
            <WatchLink className="ns-key ns-key-hl h-12 gap-2 px-6 text-base max-sm:hidden [&_svg]:size-4" />
          ) : null}
          <Button size="lg" variant="secondary" disabled={pending} onClick={() => onAction("stop")}>
            <Square />
            Stop
          </Button>
          <Button size="lg" variant="outline" disabled={pending} onClick={() => onAction("next")}>
            <SkipForward />
            {nextLabel(npShow)}
          </Button>
          <Button size="lg" variant="outline" disabled={pending} onClick={() => onAction("skip-show")}>
            <Shuffle />
            New title
          </Button>
          <Button size="lg" variant="outline" disabled={pending} onClick={() => onAction("replay")}>
            <RotateCcw />
            Reopen in mpv
          </Button>
          <NotThisOne
            episodeId={np.episodeId}
            launchId={np.launchId}
            isFilm={isFilm}
            disabled={pending}
            startTransition={startTransition}
            onStore={onStore}
            onRefresh={onRefresh}
            onError={onError}
          />
        </div>
      )}

      <div className="mt-10 flex flex-wrap items-center justify-center gap-x-3 gap-y-3">
        <span className="ns-kicker mr-2">Up next</span>
        <ul ref={strip} className="flex flex-wrap justify-center gap-3">
          {nextUp.map((item, i) => (
            <li key={i} className="ns-nc">
              <b aria-hidden>{i + 1}</b>
              {item}
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

/**
 * Nothing on air: the active channel is the headline, with one primary
 * action (Start, or whatever stands in its way) and New title beside it.
 */
function Standby({
  store,
  channel,
  enabledCount,
  setupFailures,
  starting,
  pending,
  onAction,
  onFinishSetup,
  onAddTitles,
}: {
  store: AppStore
  channel: Channel | null
  enabledCount: number
  setupFailures: number
  starting: boolean
  pending: boolean
  onAction: (action: string) => void
  onFinishSetup: () => void
  onAddTitles: () => void
}) {
  const state = standby({
    setupFailures,
    shelfSize: store.shows.length,
    enabledCount,
    channelName: channel?.name ?? null,
  })
  const paused = usePaused()
  const canStart = !pending && enabledCount > 0
  // Stopped mid-episode: it can open again where it was.
  const lastPlayed = store.runtime.nowPlaying

  return (
    <section aria-label="Standby" className="max-w-4xl">
      <p className="ns-kicker">{starting ? "Starting" : "Channel"}</p>
      <h2 className="font-display mt-5 break-words text-6xl leading-[0.95] md:text-8xl">{channelLabel(channel)}</h2>
      <p
        className={`mt-4 text-xl ${state.warn ? "text-[var(--ns-warn)]" : "text-[var(--ns-muted)]"}`}
        role="status"
      >
        {starting ? "Opening a title in mpv…" : state.line}
      </p>

      {starting ? null : (
        <div className="mt-8 flex flex-wrap gap-3">
          {state.cta === "finish-setup" ? (
            <Button size="lg" onClick={onFinishSetup}>
              <Wrench />
              Finish setup
            </Button>
          ) : state.cta === "add-titles" ? (
            <Button size="lg" onClick={onAddTitles}>
              <Plus />
              Add titles
            </Button>
          ) : (
            <>
              <Button size="lg" disabled={!canStart} onClick={() => onAction("start")}>
                {pending && !paused ? <LoaderCircle /> : <Play />}
                Start TV mode
              </Button>
              <Button size="lg" variant="outline" disabled={!canStart} onClick={() => onAction("skip-show")}>
                <Shuffle />
                New title
              </Button>
            </>
          )}
        </div>
      )}

      {lastPlayed && !starting ? (
        <p className="mt-6 text-sm text-[var(--ns-muted)]">
          Last on: {lastPlayed.showName} · {lastPlayed.label}.{" "}
          <button
            type="button"
            className="text-[var(--ns-ink)] underline underline-offset-4 hover:text-[var(--ns-link)] disabled:opacity-50"
            disabled={pending}
            onClick={() => onAction("replay")}
          >
            Reopen in mpv
          </button>
        </p>
      ) : null}
    </section>
  )
}

/** Time left until `at`, ticking each second. Renders "—" until mounted. */
function Countdown({ at }: { at: string }) {
  const [now, setNow] = useState<number | null>(null)
  usePoll(() => setNow(Date.now()), 1000)
  if (now == null) return <>—</>
  return <span className="tabular-nums">{formatDuration(Math.max(0, Date.parse(at) - now))}</span>
}

function formatDuration(ms: number) {
  const totalSec = Math.ceil(ms / 1000)
  const m = Math.floor(totalSec / 60)
  const s = totalSec % 60
  return `${m}:${String(s).padStart(2, "0")}`
}
