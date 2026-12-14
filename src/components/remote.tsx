"use client"

import { useEffect, useState, useTransition } from "react"
import Image from "next/image"
import Link from "next/link"
import {
  FastForward,
  Pause,
  Play,
  Rewind,
  Shuffle,
  SkipForward,
  Square,
  Volume1,
  Volume2,
} from "lucide-react"
import { SleepTimer } from "@/components/sleep-timer"
import type { AppStore } from "@/lib/types"
import type { PlaybackState } from "@/lib/mpv-ipc"
import { goToUnlockIfLocked } from "@/lib/locked"

const POLL_MS = 2000

function formatClock(totalSeconds: number | null): string {
  if (totalSeconds == null) return "--:--"
  const s = Math.max(0, Math.floor(totalSeconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = String(s % 60).padStart(2, "0")
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`
}

async function postJson(url: string, body: unknown) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || "Request failed")
  return data
}

export function Remote({ initial }: { initial: AppStore }) {
  const [store, setStore] = useState(initial)
  const [playback, setPlayback] = useState<PlaybackState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  useEffect(() => {
    let cancelled = false
    const poll = async () => {
      try {
        const [statusRes, playerRes] = await Promise.all([
          fetch("/api/status", { cache: "no-store" }),
          fetch("/api/player", { cache: "no-store" }),
        ])
        if (cancelled) return
        if (goToUnlockIfLocked(statusRes)) return
        if (statusRes.ok) setStore(await statusRes.json())
        if (playerRes.ok) setPlayback((await playerRes.json()).playback ?? null)
      } catch {
        // Keep the last state; the next poll will retry.
      }
    }
    const first = setTimeout(poll, 0)
    const id = setInterval(poll, POLL_MS)
    return () => {
      cancelled = true
      clearTimeout(first)
      clearInterval(id)
    }
  }, [])

  function tv(action: string) {
    setError(null)
    startTransition(async () => {
      try {
        setStore(await postJson("/api/tv", { action }))
      } catch (err) {
        setError(err instanceof Error ? err.message : "Something went wrong")
      }
    })
  }

  function player(action: "pause" | "seek" | "volume", value?: number) {
    setError(null)
    startTransition(async () => {
      try {
        const data = await postJson("/api/player", { action, value })
        setPlayback(data.playback ?? null)
      } catch (err) {
        setError(err instanceof Error ? err.message : "Something went wrong")
      }
    })
  }

  const np = store.runtime.nowPlaying
  const onAir = store.runtime.running
  const hasPlayer = playback != null
  const progress =
    playback?.position != null && playback.duration
      ? Math.min(100, (playback.position / playback.duration) * 100)
      : 0
  const status = error ?? store.runtime.lastError ?? store.runtime.notice ?? null

  return (
    <div className="relative min-h-dvh overflow-hidden">
      <div className="pointer-events-none absolute inset-0 ns-atmosphere" aria-hidden />
      <main className="relative z-10 mx-auto flex min-h-dvh w-full max-w-md flex-col gap-6 px-5 pb-8 pt-6">
        <header className="flex items-center justify-between">
          <span className="font-display text-xl text-[var(--ns-ink)]">Nightscreen</span>
          <span className={`ns-signal ${onAir ? "ns-signal-live" : ""}`}>
            {onAir ? "On air" : "Standby"}
          </span>
        </header>

        <section className="ns-panel flex gap-4 p-4">
          <div className="relative aspect-[2/3] w-24 shrink-0 overflow-hidden rounded-sm bg-[var(--ns-panel-2)]">
            {np?.poster ? (
              <Image src={np.poster} alt="" fill sizes="96px" className="object-cover" unoptimized />
            ) : null}
          </div>
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-xs uppercase tracking-[0.2em] text-[var(--ns-mint)]">
              {np ? (playback?.paused ? "Paused" : "Now playing") : "Nothing playing"}
            </p>
            <h1 className="truncate font-display text-2xl text-[var(--ns-ink)]">
              {np?.showName ?? "Ready when you are"}
            </h1>
            {np && (
              <p className="truncate text-sm text-[var(--ns-muted)]">
                S{np.season}E{np.episode} · {np.episodeName}
              </p>
            )}
          </div>
        </section>

        <section aria-label="Progress" className="space-y-1">
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--ns-line)]">
            <div
              className="h-full rounded-full bg-[var(--ns-mint)] transition-[width] duration-700"
              style={{ width: `${progress}%` }}
            />
          </div>
          <div className="flex justify-between text-xs tabular-nums text-[var(--ns-muted)]">
            <span>{formatClock(playback?.position ?? null)}</span>
            <span>{formatClock(playback?.duration ?? null)}</span>
          </div>
        </section>

        <section className="grid grid-cols-3 gap-3" aria-label="Playback">
          <RemoteButton label="Back 10 seconds" disabled={pending || !hasPlayer} onClick={() => player("seek", -10)}>
            <Rewind className="size-7" />
          </RemoteButton>
          <RemoteButton
            label={playback?.paused ? "Play" : "Pause"}
            primary
            disabled={pending || !hasPlayer}
            onClick={() => player("pause")}
          >
            {playback?.paused ? <Play className="size-9" /> : <Pause className="size-9" />}
          </RemoteButton>
          <RemoteButton label="Forward 30 seconds" disabled={pending || !hasPlayer} onClick={() => player("seek", 30)}>
            <FastForward className="size-7" />
          </RemoteButton>
          <RemoteButton label="Volume down" disabled={pending || !hasPlayer} onClick={() => player("volume", -5)}>
            <Volume1 className="size-7" />
          </RemoteButton>
          <div className="flex items-center justify-center text-sm tabular-nums text-[var(--ns-muted)]">
            {playback?.volume != null ? `${Math.round(playback.volume)}%` : ""}
          </div>
          <RemoteButton label="Volume up" disabled={pending || !hasPlayer} onClick={() => player("volume", 5)}>
            <Volume2 className="size-7" />
          </RemoteButton>
        </section>

        <section className="grid grid-cols-2 gap-3" aria-label="Episodes">
          <RemoteButton label="Next episode" wide disabled={pending} onClick={() => tv("next")}>
            <SkipForward className="size-5" /> Next episode
          </RemoteButton>
          <RemoteButton label="New show" wide disabled={pending} onClick={() => tv("skip-show")}>
            <Shuffle className="size-5" /> New show
          </RemoteButton>
        </section>

        {onAir ? (
          <RemoteButton label="Stop TV mode" wide disabled={pending} onClick={() => tv("stop")}>
            <Square className="size-5" /> Stop
          </RemoteButton>
        ) : (
          <RemoteButton
            label="Start TV mode"
            wide
            primary
            disabled={pending || store.shows.every((s) => !s.enabled)}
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

        {status && (
          <p
            className={`text-center text-sm ${
              status === store.runtime.notice ? "text-[var(--ns-muted)]" : "text-[var(--ns-warn)]"
            }`}
            role="status"
          >
            {status}
          </p>
        )}

        <Link href="/" className="mt-auto text-center text-sm text-[var(--ns-muted)] underline-offset-4 hover:underline">
          Open the full panel
        </Link>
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
        "flex items-center justify-center gap-2 rounded-xl border text-base font-medium transition active:scale-95 disabled:opacity-40",
        props.wide ? "h-14 px-4" : "aspect-square",
        props.primary
          ? "border-transparent bg-[var(--ns-mint)] text-[#062016]"
          : "border-[var(--ns-line)] bg-[var(--ns-panel)] text-[var(--ns-ink)]",
      ].join(" ")}
    >
      {props.children}
    </button>
  )
}
