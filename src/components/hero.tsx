"use client"

import { useRef, useState, type TransitionStartFunction } from "react"
import { LoaderCircle, Play, RotateCcw, Shuffle, SkipForward, Square } from "lucide-react"
import { Button } from "@/components/ui/button"
import { NotThisOne } from "@/components/not-this-one"
import { PlayerBar } from "@/components/player-bar"
import { PosterArt } from "@/components/poster-art"
import { SleepTimer } from "@/components/sleep-timer"
import { usePoll } from "@/hooks/use-poll"
import { channelLabel } from "@/lib/channels"
import { nextLabel } from "@/lib/labels"
import { enter, useOnChange } from "@/lib/motion"
import { effectiveOrder } from "@/lib/show-settings"
import type { AppStore, Channel } from "@/lib/types"

/**
 * What is on now: the poster, the title and its controls, then the strip of
 * what happens next. When the playing title changes, the poster and title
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
}: {
  store: AppStore
  channel: Channel | null
  enabledCount: number
  pending: boolean
  startTransition: TransitionStartFunction
  onAction: (action: string) => void
  onStore: (store: AppStore) => void
  onRefresh: () => Promise<void>
  onError: (message: string) => void
}) {
  const np = store.runtime.nowPlaying
  const npShow = np ? store.shows.find((s) => s.id === np.showId) : undefined
  const isFilm = npShow?.kind === "movie"
  // Only worth saying when it isn't the usual shuffle.
  const inOrder = !!npShow && !isFilm && effectiveOrder(npShow, store.policy) === "inOrder"
  const onAir = store.runtime.running
  const mock = store.policy.mockLaunch
  const idle = !onAir && enabledCount === 0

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

  return (
    <div>
      {np ? (
        <section aria-label="Now playing" className="mx-auto grid max-w-4xl items-center gap-8 sm:grid-cols-[minmax(0,220px)_minmax(0,1fr)] sm:gap-12">
          <div ref={poster} className="ns-poster ns-hero-poster relative mx-auto aspect-[2/3] w-full max-w-[220px]">
            <PosterArt src={np.poster} name={np.showName} sizes="220px" priority textClass="text-6xl" />
          </div>
          <div ref={text} className="min-w-0 space-y-5">
            <div>
              <span className="ns-tag-now">Now playing</span>
              <h2 className="font-display mt-5 break-words text-4xl leading-[1.05] md:text-6xl">{np.showName}</h2>
              <p className="mt-3 break-words text-xl font-light">
                {np.label}
                {isFilm ? null : ` · ${np.episodeName}`}
                {inOrder ? <span className="text-[var(--ns-moss-text)]"> · in order</span> : null}
              </p>
            </div>
            <PlayerBar
              key={`${np.episodeId}-${np.startedAt}`}
              active={onAir}
              mock={mock}
              skips={np.skips}
              onError={onError}
            />
            <SleepTimer sleep={store.runtime.sleep} running={onAir} onStore={onStore} onError={onError} />
          </div>
        </section>
      ) : (
        <section aria-label="Waiting" className="mx-auto max-w-xl space-y-3 py-6 text-center">
          <p className="ns-kicker">Waiting</p>
          <h2 className="font-display text-4xl leading-tight md:text-5xl">
            Nothing <span className="ns-mark">queued</span> yet
          </h2>
          <p className="text-[var(--ns-muted)]">
            {enabledCount > 0
              ? `${enabledCount} title${enabledCount === 1 ? "" : "s"} ${channel ? `in ${channel.name}` : "on your shelf"}. Hit Start TV mode and one opens fullscreen in mpv.`
              : channel
                ? `Nothing in ${channel.name} is turned on. Edit the channel, turn a title on, or pick Everything.`
                : store.shows.length > 0
                  ? "Turn on a title on your shelf, then hit Start TV mode. Nightscreen plays a pick fullscreen in mpv and moves on by itself."
                  : "Add a show or film to your shelf, then hit Start TV mode. Nightscreen plays a pick fullscreen in mpv and moves on by itself."}
          </p>
        </section>
      )}

      <div className="mt-8 flex flex-wrap justify-center gap-2">
        {!onAir ? (
          <Button size="lg" disabled={pending || enabledCount === 0} aria-describedby={idle ? "start-hint" : undefined} onClick={() => onAction("start")}>
            {pending ? <LoaderCircle /> : <Play />}
            Start TV mode
          </Button>
        ) : (
          <Button size="lg" variant="secondary" disabled={pending} onClick={() => onAction("stop")}>
            <Square />
            Stop
          </Button>
        )}
        <Button size="lg" variant="outline" disabled={pending || (!onAir && enabledCount === 0)} onClick={() => onAction("next")}>
          <SkipForward />
          {onAir ? nextLabel(npShow) : "Start with next"}
        </Button>
        <Button size="lg" variant="outline" disabled={pending || (!onAir && enabledCount === 0)} onClick={() => onAction("skip-show")}>
          <Shuffle />
          {onAir ? "New title" : "Start with a new title"}
        </Button>
        <Button size="lg" variant="outline" disabled={pending || !np} onClick={() => onAction("replay")}>
          <RotateCcw />
          Reopen in mpv
        </Button>
        {onAir && np ? (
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
        ) : null}
      </div>
      {idle ? (
        <p id="start-hint" className="mt-3 text-center text-sm text-[var(--ns-muted)]">
          {channel ? `Turn on a title in ${channel.name}, or pick another channel, to start.` : "Turn on a title to start."}
        </p>
      ) : null}

      {np ? (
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
      ) : null}
    </div>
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
