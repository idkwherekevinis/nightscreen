"use client"

import { useEffect, useRef, useState, useTransition } from "react"
import { ChevronsRight, FastForward, Pause, Play, Rewind, Volume1, Volume2 } from "lucide-react"
import { usePaused } from "@/components/session"
import { usePoll } from "@/hooks/use-poll"
import { apiErrorMessage, apiFetch } from "@/lib/api"
import type { PlaybackState } from "@/lib/mpv-ipc"
import type { SkipRange } from "@/lib/types"

const POLL_MS = 2000
/** Polls in a row without an answer from mpv before we call it disconnected. */
const MISSES_BEFORE_DISCONNECTED = 3

export function formatClock(totalSeconds: number | null): string {
  if (totalSeconds == null) return "--:--"
  const s = Math.max(0, Math.floor(totalSeconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = String(s % 60).padStart(2, "0")
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`
}

const SKIP_LABELS: Record<SkipRange["kind"], string> = {
  op: "Skip intro",
  ed: "Skip ending",
  recap: "Skip recap",
}

/**
 * The opening, ending or recap playback is in, by mpv's position, with the
 * key's label ("Skip intro"). Same test as scripts/mpv-skip.lua, so the key
 * shows when the script would skip.
 */
export function currentSkip(
  skips: SkipRange[] | undefined,
  position: number | null | undefined,
): { range: SkipRange; label: string } | null {
  if (!skips?.length || position == null) return null
  const range = skips.find((r) => position >= r.start && position < r.end - 0.5)
  return range ? { range, label: SKIP_LABELS[range.kind] ?? "Skip" } : null
}

/** Elements that have their own use for Space and the arrow keys. */
export const OWNS_KEYS =
  "[role=switch], a, input, textarea, select, button, [role=listbox], ul, [contenteditable]:not([contenteditable=false])"

/** A progress bar that says "12:03 of 23:40" to screen readers. */
export function ProgressBar({ playback }: { playback: PlaybackState | null }) {
  const position = playback?.position ?? null
  const duration = playback?.duration ?? null
  const progress =
    position != null && duration ? Math.min(100, (position / duration) * 100) : 0
  const known = position != null && duration != null && duration > 0
  return (
    <div
      className="ns-progress"
      role="progressbar"
      aria-label="Episode progress"
      aria-valuemin={0}
      aria-valuemax={known ? Math.round(duration) : undefined}
      aria-valuenow={known ? Math.round(Math.min(position, duration)) : undefined}
      aria-valuetext={known ? `${formatClock(position)} of ${formatClock(duration)}` : "Unknown"}
    >
      <div style={{ transform: `scaleX(${progress / 100})` }} />
    </div>
  )
}

/**
 * Progress, pause, seek and volume for the episode open in mpv, with keyboard
 * shortcuts: Space pauses, ← and → skip 10 and 30 seconds, ↑ and ↓ change the volume.
 */
export function PlayerBar({
  active,
  mock = false,
  skips,
  onError,
}: {
  /** Something is playing (or starting), so it's worth asking mpv. */
  active: boolean
  /** Mock launches are on, so no mpv will ever answer. */
  mock?: boolean
  /** Openings, endings and recaps of this episode (a Skip key shows inside one). */
  skips?: SkipRange[]
  onError: (message: string) => void
}) {
  const [playback, setPlayback] = useState<PlaybackState | null>(null)
  const [misses, setMisses] = useState(0)
  const [sending, startTransition] = useTransition()
  const paused = usePaused()
  const pending = paused || sending
  const bar = useRef<HTMLDivElement>(null)

  usePoll(
    async () => {
      try {
        const res = await apiFetch("/api/player", { cache: "no-store" })
        if (!res.ok) throw new Error("player poll failed")
        const next = ((await res.json()).playback ?? null) as PlaybackState | null
        setPlayback(next)
        setMisses((n) => (next ? 0 : n + 1))
      } catch {
        setMisses((n) => n + 1)
      }
    },
    POLL_MS,
    { enabled: active && !mock },
  )

  function send(action: "pause" | "seek" | "volume" | "skip", value?: number) {
    startTransition(async () => {
      try {
        const res = await apiFetch("/api/player", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, value }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(apiErrorMessage(data, "The player didn't answer"))
        setPlayback(data.playback ?? null)
      } catch (err) {
        onError(err instanceof Error ? err.message : "The player didn't answer")
      }
    })
  }

  const live = active && !mock && playback != null
  const skip = live ? currentSkip(skips, playback?.position) : null
  const disconnected = mock || misses >= MISSES_BEFORE_DISCONNECTED

  useEffect(() => {
    if (!live || paused) return
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return
      const actions: Record<string, () => void> = {
        " ": () => send("pause"),
        ArrowLeft: () => send("seek", -10),
        ArrowRight: () => send("seek", 30),
        ArrowUp: () => send("volume", 5),
        ArrowDown: () => send("volume", -5),
      }
      const run = actions[event.key]
      if (!run) return
      const target = event.target instanceof Element ? event.target : null
      const inBar = target != null && bar.current?.contains(target) === true
      // Switches, links, fields, lists and other buttons keep their own keys.
      if (target && !inBar && target.closest(OWNS_KEYS)) return
      if (target instanceof HTMLElement && target.isContentEditable) return
      // Arrows scroll the page unless focus is on nothing or on the player.
      const onBody = target == null || target === document.body || target === document.documentElement
      if (event.key.startsWith("Arrow") && !onBody && !inBar) return
      // The player's own buttons already react to Space; don't fire twice.
      if (event.key === " " && target instanceof HTMLButtonElement) return
      event.preventDefault()
      run()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
    // send only closes over stable setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, paused])

  if (!active) return null

  return (
    <div ref={bar} className="space-y-3" role="group" aria-label="Player">
      <div className="space-y-1">
        <ProgressBar playback={live ? playback : null} />
        <div className="flex flex-wrap justify-between gap-x-3 text-xs tabular-nums text-[var(--ns-muted)]">
          <span>{formatClock(live ? (playback?.position ?? null) : null)}</span>
          {live ? (
            <span>{formatClock(playback?.duration ?? null)}</span>
          ) : disconnected ? (
            <span role="status">
              mpv isn&apos;t connected.{" "}
              <a href="#setup" className="text-[var(--ns-ink)] underline underline-offset-2">
                See Setup.
              </a>
            </span>
          ) : (
            <span role="status">Waiting for the player…</span>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <IconButton label="Back 10 seconds (←)" disabled={!live || pending} onClick={() => send("seek", -10)}>
          <Rewind />
        </IconButton>
        <IconButton
          label={playback?.paused ? "Play (Space)" : "Pause (Space)"}
          primary
          disabled={!live || pending}
          onClick={() => send("pause")}
        >
          {playback?.paused ? <Play /> : <Pause />}
        </IconButton>
        <IconButton label="Forward 30 seconds (→)" disabled={!live || pending} onClick={() => send("seek", 30)}>
          <FastForward />
        </IconButton>
        <span className="mx-2 h-5 w-px bg-[var(--ns-line)]" aria-hidden />
        <IconButton label="Volume down (↓)" disabled={!live || pending} onClick={() => send("volume", -5)}>
          <Volume1 />
        </IconButton>
        <span className="w-10 text-center text-xs tabular-nums text-[var(--ns-muted)]">
          {live && playback?.volume != null ? `${Math.round(playback.volume)}%` : "--%"}
        </span>
        <IconButton label="Volume up (↑)" disabled={!live || pending} onClick={() => send("volume", 5)}>
          <Volume2 />
        </IconButton>
        {skip ? (
          <button
            type="button"
            title={`${skip.label} (S in mpv)`}
            disabled={pending}
            onClick={() => send("skip")}
            className="ns-key ns-key-hl ml-1 h-10 gap-1.5 px-4 text-sm [&_svg]:size-4"
          >
            <ChevronsRight aria-hidden /> {skip.label}
          </button>
        ) : null}
      </div>
    </div>
  )
}

function IconButton(props: {
  label: string
  onClick: () => void
  disabled?: boolean
  primary?: boolean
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
        "ns-key size-10 [&_svg]:size-4",
        props.primary ? "ns-key-hl" : "",
      ].join(" ")}
    >
      {props.children}
    </button>
  )
}
