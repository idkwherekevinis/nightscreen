"use client"

import { useEffect, useRef, type KeyboardEvent } from "react"
import { Check } from "lucide-react"
import type { Watching } from "@/components/watch/use-watch"
import { audioLabel, subtitleLabel } from "@/lib/watch/tracks"

export type Menu = "subtitles" | "audio"

type Option = { id: string | null; name: string; detail: string; disabled?: boolean }

const FOOT: Record<Menu, string> = {
  subtitles: "Subtitles are drawn by your browser. Changing them won’t restart the video.",
  audio: "Switching audio keeps your place. Peak may prepare the stream again for a few seconds.",
}

function options(kind: Menu, watch: Watching): Option[] {
  const { probe, audioId, controller } = watch
  if (!probe) return []
  if (kind === "subtitles") {
    return [
      { id: null, name: "Off", detail: "" },
      ...probe.subtitles.map((track, i) => ({ id: track.id, ...subtitleLabel(track, i) })),
    ]
  }
  const canSwitch = controller.canSwitchAudio()
  return probe.audioTracks.map((track, i) => ({
    id: track.id,
    ...audioLabel(track, i),
    disabled: !canSwitch && track.id !== audioId,
  }))
}

export function TrackMenu({ kind, watch, onClose }: { kind: Menu; watch: Watching; onClose: () => void }) {
  const dialog = useRef<HTMLElement>(null)
  const selected = kind === "subtitles" ? watch.subtitleId : watch.audioId
  const title = kind === "subtitles" ? "Subtitles" : "Audio"

  useEffect(() => {
    const opener = document.activeElement
    dialog.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus()
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus()
    }
  }, [])

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    // The player's shortcuts don't apply while a menu is open.
    event.stopPropagation()
    if (event.key === "Escape") {
      event.preventDefault()
      onClose()
      return
    }
    const nodes = [...(dialog.current?.querySelectorAll<HTMLElement>("button:not([disabled])") ?? [])]
    const at = nodes.indexOf(document.activeElement as HTMLElement)
    const step =
      event.key === "ArrowDown" || (event.key === "Tab" && !event.shiftKey)
        ? 1
        : event.key === "ArrowUp" || event.key === "Tab"
          ? -1
          : 0
    if (!step) return
    event.preventDefault()
    nodes[(at + step + nodes.length) % nodes.length]?.focus()
  }

  return (
    <>
      <div className="w-menu-backdrop" onClick={onClose} />
      <section
        ref={dialog}
        className={`w-menu ns-panel ${kind}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onKeyDown={onKeyDown}
      >
        <div className="w-menu-head">
          <h2>{title}</h2>
          <button type="button" className="w-menu-close" onClick={onClose}>
            Close
          </button>
        </div>
        <div role="radiogroup" aria-label={title}>
          {options(kind, watch).map((option) => (
            <button
              key={option.id ?? "off"}
              type="button"
              role="radio"
              aria-checked={option.id === selected}
              disabled={option.disabled}
              className="w-menu-option"
              onClick={() => {
                if (kind === "subtitles") watch.controller.chooseSubtitle(option.id)
                else if (option.id) watch.controller.chooseAudio(option.id)
                onClose()
              }}
            >
              <span>
                <b>{option.name}</b>
                {option.detail ? <small>{option.detail}</small> : null}
              </span>
              {option.id === selected ? <Check aria-hidden /> : null}
            </button>
          ))}
        </div>
        <p className="w-menu-foot">{FOOT[kind]}</p>
      </section>
    </>
  )
}
