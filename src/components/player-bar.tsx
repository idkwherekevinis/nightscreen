"use client"

import { useEffect, useState, useTransition } from "react"
import { FastForward, Pause, Play, Rewind, Volume1, Volume2 } from "lucide-react"
import type { PlaybackState } from "@/lib/mpv-ipc"

const POLL_MS = 2000

export function formatClock(totalSeconds: number | null): string {
  if (totalSeconds == null) return "--:--"
  const s = Math.max(0, Math.floor(totalSeconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = String(s % 60).padStart(2, "0")
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`
}

/** True when a key press is meant for a text field, not for the player. */
function typingInField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)
}

/**
 * Progress, pause, seek and volume for the episode open in mpv, with keyboard
 * shortcuts: Space pauses, ← and → skip 10 and 30 seconds, ↑ and ↓ change the volume.
 */
export function PlayerBar({
  active,
  onError,
}: {
  /** Something is playing (or starting), so it's worth asking mpv. */
  active: boolean
  onError: (message: string) => void
}) {
  const [playback, setPlayback] = useState<PlaybackState | null>(null)
  const [pending, startTransition] = useTransition()

  useEffect(() => {
    if (!active) return
    let cancelled = false
    const poll = async () => {
      try {
        const res = await fetch("/api/player", { cache: "no-store" })
        if (!cancelled && res.ok) setPlayback((await res.json()).playback ?? null)
      } catch {
        // The next poll tries again.
      }
    }
    const first = setTimeout(poll, 0)
    const id = setInterval(poll, POLL_MS)
    return () => {
      cancelled = true
      clearTimeout(first)
      clearInterval(id)
    }
  }, [active])

  function send(action: "pause" | "seek" | "volume", value?: number) {
    startTransition(async () => {
      try {
        const res = await fetch("/api/player", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, value }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || "The player didn't answer")
        setPlayback(data.playback ?? null)
      } catch (err) {
        onError(err instanceof Error ? err.message : "The player didn't answer")
      }
    })
  }

  const live = active && playback != null

  useEffect(() => {
    if (!live) return
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || typingInField(event.target)) return
      const actions: Record<string, () => void> = {
        " ": () => send("pause"),
        ArrowLeft: () => send("seek", -10),
        ArrowRight: () => send("seek", 30),
        ArrowUp: () => send("volume", 5),
        ArrowDown: () => send("volume", -5),
      }
      const run = actions[event.key]
      if (!run) return
      // Buttons also react to Space; let them, so nothing fires twice.
      if (event.key === " " && event.target instanceof HTMLButtonElement) return
      event.preventDefault()
      run()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
    // send only closes over stable setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live])

  if (!active) return null

  const progress =
    playback?.position != null && playback.duration
      ? Math.min(100, (playback.position / playback.duration) * 100)
      : 0

  return (
    <div className="space-y-3" aria-label="Player">
      <div className="space-y-1">
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--ns-line)]">
          <div
            className="h-full rounded-full bg-[var(--ns-mint)] transition-[width] duration-700"
            style={{ width: `${progress}%` }}
          />
        </div>
        <div className="flex justify-between text-xs tabular-nums text-[var(--ns-muted)]">
          <span>{formatClock(playback?.position ?? null)}</span>
          <span>{live ? formatClock(playback?.duration ?? null) : "Waiting for the player…"}</span>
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
          {playback?.volume != null ? `${Math.round(playback.volume)}%` : ""}
        </span>
        <IconButton label="Volume up (↑)" disabled={!live || pending} onClick={() => send("volume", 5)}>
          <Volume2 />
        </IconButton>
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
        "flex size-10 items-center justify-center rounded-full border transition active:scale-95 disabled:opacity-35 [&_svg]:size-4",
        props.primary
          ? "border-transparent bg-[var(--ns-mint)] text-[#062016]"
          : "border-[var(--ns-line)] bg-[var(--ns-panel)] text-[var(--ns-ink)] hover:border-[var(--ns-mint)]/40",
      ].join(" ")}
    >
      {props.children}
    </button>
  )
}
