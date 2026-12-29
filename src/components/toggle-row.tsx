"use client"

import { usePaused } from "@/components/session"
import {
  switchThumbClass,
  switchThumbOff,
  switchThumbOn,
  switchTrackClass,
  switchTrackOff,
  switchTrackOn,
} from "@/components/ui/switch"

/** A labelled on/off row; the whole row is the switch. Looks like ui/switch. */
export function ToggleRow(props: {
  id: string
  label: string
  checked: boolean
  onChange: (value: boolean) => void
  disabled?: boolean
}) {
  const paused = usePaused()
  return (
    <button
      type="button"
      id={props.id}
      role="switch"
      aria-checked={props.checked}
      disabled={props.disabled || paused}
      className="flex w-full min-w-0 items-center justify-between gap-4 rounded-lg py-1.5 text-left hover:bg-[var(--ns-hover)] disabled:cursor-not-allowed disabled:opacity-50"
      onClick={() => props.onChange(!props.checked)}
    >
      <span className="min-w-0 break-words text-sm font-medium text-[var(--ns-ink)]">
        {props.label}
      </span>
      <span
        aria-hidden
        className={`${switchTrackClass} ${props.checked ? switchTrackOn : switchTrackOff}`}
      >
        <span
          className={`${switchThumbClass} ${props.checked ? switchThumbOn : switchThumbOff}`}
        />
      </span>
    </button>
  )
}
