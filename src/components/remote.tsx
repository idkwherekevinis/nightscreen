"use client"

import { useState, useTransition } from "react"
import Link from "next/link"
import {
  ChevronsRight,
  FastForward,
  Monitor,
  MonitorOff,
  Pause,
  Play,
  Rewind,
  Shuffle,
  SkipForward,
  Square,
  Volume1,
  Volume2,
} from "lucide-react"
import { NotThisOne } from "@/components/not-this-one"
import { ProgressBar, currentSkip, formatClock } from "@/components/player-bar"
import { PosterArt } from "@/components/poster-art"
import { SleepTimer } from "@/components/sleep-timer"
import { ThemeToggle } from "@/components/theme-toggle"
import { usePoll } from "@/hooks/use-poll"
import type { AppStore } from "@/lib/types"
import type { PlaybackState } from "@/lib/mpv-ipc"
import type { ScreenStatus } from "@/lib/screen"
import { nextLabel } from "@/lib/labels"
import { goToUnlockIfLocked } from "@/lib/locked"
import { effectiveOrder } from "@/lib/show-settings"
import { activeChannel, channelHasShow, channelLabel, enabledInChannel } from "@/lib/channels"

const POLL_MS = 2000
/** Failed status polls in a row before we say the connection is lost. */
const FAILS_BEFORE_LOST = 2

/** What each action is called in "Couldn't …" messages. */
const ACTION_NAMES: Record<string, string> = {
  start: "start TV mode",
  stop: "stop",
  next: "skip",
  "skip-show": "switch shows",
  pause: "pause",
  seek: "seek",
  volume: "change the volume",
  skip: "skip that part",
  channel: "switch channels",
  screen: "switch the screen",
}

async function postJson(url: string, body: unknown) {
  let res: Response
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
  } catch {
    // The request never reached the server.
    throw new Error("unreachable")
  }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || "Request failed")
  return data
}

function describeError(action: string, err: unknown): string {
  const what = ACTION_NAMES[action] ?? "do that"
  const message = err instanceof Error ? err.message : ""
  if (message === "unreachable" || message === "Request failed" || !message) {
    return `Couldn't ${what}. Is Nightscreen running?`
  }
  return `Couldn't ${what}. ${message}`
}

export function Remote({ initial }: { initial: AppStore }) {
  const [store, setStore] = useState(initial)
  const [playback, setPlayback] = useState<PlaybackState | null>(null)
  const [screen, setScreen] = useState<ScreenStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [statusFails, setStatusFails] = useState(0)
  const [pending, startTransition] = useTransition()
  const onAir = store.runtime.running

  async function refreshStatus() {
    try {
      const res = await fetch("/api/status", { cache: "no-store" })
      if (goToUnlockIfLocked(res)) return
      if (!res.ok) throw new Error("status failed")
      setStore(await res.json())
      setStatusFails(0)
    } catch {
      setStatusFails((n) => n + 1)
    }
  }

  usePoll(refreshStatus, POLL_MS, { immediate: false })

  // mpv only exists while TV mode runs; don't ask it otherwise.
  usePoll(
    async () => {
      const res = await fetch("/api/player", { cache: "no-store" })
      if (res.ok) setPlayback((await res.json()).playback ?? null)
    },
    POLL_MS,
    { enabled: onAir },
  )

  usePoll(async () => {
    const res = await fetch("/api/screen", { cache: "no-store" })
    if (res.ok) setScreen(await res.json())
  }, POLL_MS)

  function switchScreen(action: "off" | "on") {
    setError(null)
    startTransition(async () => {
      try {
        setScreen(await postJson("/api/screen", { action }))
      } catch (err) {
        setError(describeError("screen", err))
      }
    })
  }

  function tv(action: string, extra?: Record<string, unknown>) {
    setError(null)
    startTransition(async () => {
      try {
        setStore(await postJson("/api/tv", { action, ...extra }))
      } catch (err) {
        setError(describeError(action, err))
      }
    })
  }

  function player(action: "pause" | "seek" | "volume" | "skip", value?: number) {
    setError(null)
    startTransition(async () => {
      try {
        const data = await postJson("/api/player", { action, value })
        setPlayback(data.playback ?? null)
      } catch (err) {
        setError(describeError(action, err))
      }
    })
  }

  const np = store.runtime.nowPlaying
  const npShow = np ? store.shows.find((s) => s.id === np.showId) : undefined
  const npInOrder = !!npShow && npShow.kind !== "movie" && effectiveOrder(npShow, store.policy) === "inOrder"
  const mock = store.policy.mockLaunch
  // A stale answer from before Stop doesn't count.
  const hasPlayer = onAir && playback != null
  const shown = hasPlayer ? playback : null
  // Inside an opening, ending or recap of this episode (see scripts/mpv-skip.lua).
  const skip = hasPlayer && np?.playerStarted ? currentSkip(np.skips, shown?.position) : null
  const lostConnection = statusFails >= FAILS_BEFORE_LOST
  const problem = error ?? store.runtime.lastError ?? null
  const notice = problem ? null : (store.runtime.notice ?? null)
  const channels = store.channels ?? []
  const channel = activeChannel(store)
  // Start picks from the shows that are on in the active channel.
  const noneEnabled = enabledInChannel(store, channel) === 0
  // A film isn't an episode, so the skip-ahead control doesn't call it one.
  const advance = onAir ? nextLabel(npShow) : null
  // What's on came from another channel: the next pick won't.
  const fromElsewhere = onAir && !!channel && !!npShow && !channelHasShow(channel, npShow)
  const hint = !hasPlayer && !problem && !notice && !(noneEnabled && !onAir)
    ? onAir && mock
      ? "Mock mode: nothing opens in mpv, so these controls stay off."
      : "Controls wake up once an episode opens."
    : null

  return (
    <div className="relative min-h-dvh">
      <p className="sr-only" aria-live="polite">
        {np ? `Now playing ${np.showName}, ${np.label}` : ""}
      </p>
      <main className="relative z-10 mx-auto flex min-h-dvh w-full max-w-md flex-col gap-6 px-4 pb-8 pt-6 sm:px-5">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <span className="ns-wordmark text-3xl">
            Night<i>screen</i>
          </span>
          <span className={`ns-signal ${onAir ? "ns-signal-live" : ""}`} aria-live="polite">
            {onAir ? (mock ? "On air · mock" : "On air") : "Standby"}
          </span>
        </header>

        {lostConnection ? (
          <p
            className="rounded-xl border border-[var(--ns-warn)] bg-[var(--ns-panel)] px-3 py-2 text-center text-sm text-[var(--ns-warn)]"
            role="status"
          >
            Lost connection, retrying…
          </p>
        ) : null}

        <section className="ns-panel flex gap-4 p-4">
          <div className="ns-poster ns-hero-poster relative aspect-[2/3] w-24 shrink-0 !outline-offset-4 !outline-[3px]">
            <PosterArt
              src={np?.poster}
              name={np?.showName ?? "Night Screen"}
              sizes="96px"
              textClass="text-4xl"
            />
          </div>
          <div className="min-w-0 flex-1 space-y-1">
            <p className="ns-kicker pb-1">
              {np ? (shown?.paused ? "Paused" : "Now playing") : "Nothing playing"}
              {channels.length > 0 ? (
                <span> · {channelLabel(channel)}</span>
              ) : null}
            </p>
            <h1 className="line-clamp-2 break-words font-display text-2xl leading-tight min-[360px]:text-3xl">
              {np?.showName ?? "Ready when you are"}
            </h1>
            {np && (
              <p className="line-clamp-2 break-words text-sm text-[var(--ns-muted)]">
                {np.label}
                {npShow?.kind === "movie" ? null : ` · ${np.episodeName}`}
                {npInOrder ? <span className="text-[var(--ns-link)]"> · in order</span> : null}
              </p>
            )}
          </div>
        </section>

        {channels.length > 0 ? (
          <section aria-label="Channel" className="flex items-end gap-3">
            <div className="min-w-0 flex-1 space-y-1">
              <label htmlFor="remote-channel" className="ns-kicker block">
                Channel
              </label>
              <select
                id="remote-channel"
                className="ns-select h-12"
                value={channel?.id ?? ""}
                disabled={pending}
                aria-describedby={fromElsewhere ? "remote-channel-note" : undefined}
                onChange={(e) => tv("channel", { channelId: e.target.value || null, now: false })}
              >
                <option value="">
                  {channelLabel(null)} ({enabledInChannel(store, null)} on)
                </option>
                {channels.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({enabledInChannel(store, c)} on)
                  </option>
                ))}
              </select>
            </div>
            {fromElsewhere ? (
              <RemoteButton
                label={`Start ${channelLabel(channel)} now`}
                wide
                disabled={pending}
                onClick={() => tv("channel", { channelId: channel?.id ?? null, now: true })}
              >
                <SkipForward className="size-5 shrink-0" /> Now
              </RemoteButton>
            ) : null}
          </section>
        ) : null}
        {fromElsewhere ? (
          <p id="remote-channel-note" className="-mt-4 text-xs text-[var(--ns-muted)]">
            The next pick comes from {channelLabel(channel)}.
          </p>
        ) : null}

        <section aria-label="Progress" className="space-y-1">
          <ProgressBar playback={shown} />
          <div className="flex justify-between text-xs tabular-nums text-[var(--ns-muted)]">
            <span>{formatClock(shown?.position ?? null)}</span>
            <span>{formatClock(shown?.duration ?? null)}</span>
          </div>
        </section>

        <section className="grid grid-cols-3 gap-3" aria-label="Playback">
          <RemoteButton label="Back 10 seconds" disabled={pending || !hasPlayer} onClick={() => player("seek", -10)}>
            <Rewind className="size-7" />
          </RemoteButton>
          <RemoteButton
            label={shown?.paused ? "Play" : "Pause"}
            primary
            disabled={pending || !hasPlayer}
            onClick={() => player("pause")}
          >
            {shown?.paused ? <Play className="size-9" /> : <Pause className="size-9" />}
          </RemoteButton>
          <RemoteButton label="Forward 30 seconds" disabled={pending || !hasPlayer} onClick={() => player("seek", 30)}>
            <FastForward className="size-7" />
          </RemoteButton>
          <RemoteButton label="Volume down" disabled={pending || !hasPlayer} onClick={() => player("volume", -5)}>
            <Volume1 className="size-7" />
          </RemoteButton>
          <div
            className="flex items-center justify-center text-sm tabular-nums text-[var(--ns-muted)]"
            aria-label="Volume"
          >
            {shown?.volume != null ? `${Math.round(shown.volume)}%` : "--%"}
          </div>
          <RemoteButton label="Volume up" disabled={pending || !hasPlayer} onClick={() => player("volume", 5)}>
            <Volume2 className="size-7" />
          </RemoteButton>
        </section>

        {skip ? (
          <RemoteButton label={skip.label} wide primary disabled={pending} onClick={() => player("skip")}>
            <ChevronsRight className="size-5 shrink-0" /> {skip.label}
          </RemoteButton>
        ) : null}

        {hint ? (
          <p className="-mt-2 text-center text-xs text-[var(--ns-muted)]">{hint}</p>
        ) : null}

        <section className="grid grid-cols-2 gap-3" aria-label="Episodes">
          <RemoteButton
            label={advance ?? "Start with the next title"}
            wide
            disabled={pending || (!onAir && noneEnabled)}
            onClick={() => tv("next")}
          >
            <SkipForward className="size-5 shrink-0" />
            <span className="min-[400px]:hidden">{advance === "Up next" ? "Up next" : "Next"}</span>
            <span className="hidden min-[400px]:inline">{advance ?? "Next episode"}</span>
          </RemoteButton>
          <RemoteButton
            label={onAir ? "New title" : "Start with a new title"}
            wide
            disabled={pending || (!onAir && noneEnabled)}
            onClick={() => tv("skip-show")}
          >
            <Shuffle className="size-5 shrink-0" /> New title
          </RemoteButton>
        </section>

        {onAir && np ? (
          <NotThisOne
            remote
            episodeId={np.episodeId}
            launchId={np.launchId}
            isFilm={npShow?.kind === "movie"}
            disabled={pending}
            startTransition={startTransition}
            onStore={setStore}
            onRefresh={refreshStatus}
            onError={(message) => setError(`Couldn't do that. ${message}`)}
          />
        ) : null}

        {screen?.available ? (
          <>
            <RemoteButton
              label={screen.on ? "Turn screen off" : "Turn screen on"}
              wide
              disabled={pending}
              onClick={() => switchScreen(screen.on ? "off" : "on")}
            >
              {screen.on ? <MonitorOff className="size-5 shrink-0" /> : <Monitor className="size-5 shrink-0" />}
              {screen.on ? "Turn screen off" : "Turn screen on"}
            </RemoteButton>
            {screen.pausedByScreenOff ? (
              <p className="-mt-4 text-center text-xs text-[var(--ns-muted)]">
                Paused while the screen is off. It plays again when the screen comes back.
              </p>
            ) : null}
          </>
        ) : null}

        {onAir ? (
          <RemoteButton label="Stop TV mode" wide disabled={pending} onClick={() => tv("stop")}>
            <Square className="size-5" /> Stop
          </RemoteButton>
        ) : (
          <RemoteButton
            label="Start TV mode"
            wide
            primary
            disabled={pending || noneEnabled}
            onClick={() => tv("start")}
          >
            <Play className="size-5" /> Start TV mode
          </RemoteButton>
        )}

        {onAir ? (
          <section className="ns-panel p-4">
            <SleepTimer
              compact
              sleep={store.runtime.sleep}
              running={onAir}
              onStore={setStore}
              onError={setError}
            />
          </section>
        ) : null}

        {noneEnabled && !onAir ? (
          <p className="-mt-2 text-center text-xs text-[var(--ns-muted)]">
            {channel
              ? `Nothing in ${channel.name} is on. Pick another channel, or turn a title on in the full panel.`
              : "Turn on a title in the full panel to start."}
          </p>
        ) : null}

        {problem ? (
          <p className="break-words text-center text-sm text-[var(--ns-warn)]" role="status">
            {problem}
          </p>
        ) : notice ? (
          <p className="break-words text-center text-sm text-[var(--ns-muted)]" role="status">
            {notice}
          </p>
        ) : null}

        <div className="mt-auto flex flex-col items-center gap-3 pt-3">
          <Link href="/" className="py-2 text-sm text-[var(--ns-muted)] underline-offset-4 hover:underline">
            Open the full panel
          </Link>
          <ThemeToggle />
        </div>
      </main>
    </div>
  )
}

function RemoteButton(props: {
  label: string
  onClick: () => void
  disabled?: boolean
  primary?: boolean
  wide?: boolean
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={props.label}
      title={props.label}
      disabled={props.disabled}
      onClick={props.onClick}
      className={[
        "ns-key gap-2 text-sm",
        props.wide ? "h-14 whitespace-nowrap px-3" : "aspect-square !rounded-3xl",
        props.primary ? "ns-key-hl" : "",
      ].join(" ")}
    >
      {props.children}
    </button>
  )
}
