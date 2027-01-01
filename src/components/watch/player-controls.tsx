"use client"

import { useEffect, useRef, type CSSProperties } from "react"
import { AudioLines, Captions, Maximize, Minimize, Pause, Play, SkipForward, Volume2, VolumeX } from "lucide-react"
import { OWNS_KEYS, formatClock } from "@/components/player-bar"
import type { Menu } from "@/components/watch/track-menu"
import type { Watching } from "@/components/watch/use-watch"
import { canSeek, trackGradient } from "@/lib/watch/seek"

export function Progress({ position, duration }: { position: number; duration: number | null }) {
  const ratio = duration ? Math.min(1, position / duration) : 0
  return (
    <div
      className="ns-progress w-grow"
      role="progressbar"
      aria-label="Episode progress"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(ratio * 100)}
      aria-valuetext={duration ? `${formatClock(position)} of ${formatClock(duration)}` : "Unknown"}
    >
      <div style={{ transform: `scaleX(${ratio})` }} />
    </div>
  )
}

/** Space pauses, ← and → skip 10 and 30 seconds, ↑ and ↓ change the volume. */
function useShortcuts(watch: Watching, area: React.RefObject<HTMLElement | null>) {
  const { controller } = watch
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return
      const volume = () => controller.getSnapshot().volume
      const actions: Record<string, () => void> = {
        " ": controller.togglePlay,
        ArrowLeft: () => controller.seekBy(-10),
        ArrowRight: () => controller.seekBy(30),
        ArrowUp: () => controller.setVolume(volume() + 5),
        ArrowDown: () => controller.setVolume(volume() - 5),
      }
      const run = actions[event.key]
      if (!run) return
      const target = event.target instanceof Element ? event.target : null
      const inside = target != null && area.current?.contains(target) === true
      if (target && !inside && target.closest(OWNS_KEYS)) return
      const onBody = target == null || target === document.body || target === document.documentElement
      if (event.key.startsWith("Arrow") && !onBody && !inside) return
      // A range input and a button already react to their own keys.
      if (target instanceof HTMLInputElement) return
      if (event.key === " " && target instanceof HTMLButtonElement) return
      event.preventDefault()
      run()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [controller, area])
}

export function PlayerControls({
  watch,
  duration,
  nextLabel,
  fullscreen,
  onFullscreen,
  onMenu,
  className = "",
}: {
  watch: Watching
  duration: number | null
  nextLabel: string
  fullscreen: boolean
  onFullscreen: () => void
  onMenu: (menu: Menu) => void
  className?: string
}) {
  const { controller, model, probe, position, paused, volume, muted } = watch
  const area = useRef<HTMLElement>(null)
  useShortcuts(watch, area)

  const session = model.session
  const launchId = session.kind === "watching" ? session.launchId : null
  const live = model.server?.launchId === launchId ? model.server?.browser : undefined
  const ranges = live ? live.readyRanges : (probe?.readyRanges ?? null)
  const seekable = canSeek(live ? live.seekable : !!probe?.seekable, ranges) && !!duration
  const note = watch.hint ?? (seekable ? null : "Seeking isn’t available for this stream.")
  const level = muted ? 0 : volume

  return (
    <section ref={area} className={`w-controls ${className}`} aria-label="Player">
      <div className="w-timeline">
        <span>{formatClock(position)}</span>
        {seekable && ranges && duration ? (
          <input
            className="w-range w-seek"
            type="range"
            aria-label="Seek within the ready part of the episode"
            aria-valuetext={`${formatClock(position)} of ${formatClock(duration)}`}
            min={0}
            max={Math.round(duration)}
            value={Math.round(position)}
            onChange={(e) => controller.seekTo(Number(e.target.value))}
            style={{ "--track": trackGradient(position, duration, ranges) } as CSSProperties}
          />
        ) : (
          <Progress position={position} duration={duration} />
        )}
        <span>{formatClock(duration)}</span>
      </div>
      {note ? (
        <p className="w-seek-note" role="status">
          {note}
        </p>
      ) : null}
      <div className="w-control-row">
        <button
          type="button"
          className="ns-key ns-key-hl w-main"
          aria-label={paused ? "Play" : "Pause"}
          title={paused ? "Play" : "Pause"}
          onClick={controller.togglePlay}
        >
          {paused ? <Play aria-hidden /> : <Pause aria-hidden />}
        </button>
        <button type="button" className="ns-key w-btn w-next" onClick={controller.next}>
          <SkipForward aria-hidden />
          <span>{nextLabel}</span>
        </button>
        <span className="w-spacer w-desktop-only" />
        <div className="w-volume">
          <button
            type="button"
            className="w-plain"
            aria-label={muted ? "Unmute" : "Mute"}
            aria-pressed={muted}
            onClick={controller.toggleMute}
          >
            {level === 0 ? <VolumeX aria-hidden /> : <Volume2 aria-hidden />}
          </button>
          {watch.volumeSettable ? (
            <>
              <input
                className="w-range w-vol"
                type="range"
                aria-label="Volume on this device"
                min={0}
                max={100}
                value={level}
                onChange={(e) => controller.setVolume(Number(e.target.value))}
                style={
                  {
                    "--track": `linear-gradient(to right, var(--ns-hl) 0 ${level}%, var(--ns-line) ${level}% 100%)`,
                  } as CSSProperties
                }
              />
              <span className="w-vol-num w-desktop-only">{level}%</span>
            </>
          ) : null}
        </div>
        <div className="w-tracks">
          <button
            type="button"
            className={`ns-key w-btn w-track${watch.subtitleId ? " w-track-on" : ""}`}
            aria-haspopup="dialog"
            disabled={!probe?.subtitles.length}
            onClick={() => onMenu("subtitles")}
          >
            <Captions aria-hidden />
            <span>Subtitles</span>
          </button>
          <button
            type="button"
            className="ns-key w-btn w-track"
            aria-haspopup="dialog"
            disabled={!probe?.audioTracks.length}
            onClick={() => onMenu("audio")}
          >
            <AudioLines aria-hidden />
            <span>Audio</span>
          </button>
        </div>
        <button
          type="button"
          className="ns-key w-fullscreen"
          aria-label={fullscreen ? "Exit fullscreen" : "Fullscreen"}
          title={fullscreen ? "Exit fullscreen" : "Fullscreen"}
          onClick={onFullscreen}
        >
          {fullscreen ? <Minimize aria-hidden /> : <Maximize aria-hidden />}
        </button>
      </div>
    </section>
  )
}
