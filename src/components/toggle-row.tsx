"use client"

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
  return (
    <button
      type="button"
      id={props.id}
      role="switch"
      aria-checked={props.checked}
      disabled={props.disabled}
      className="flex w-full min-w-0 items-center justify-between gap-4 py-1.5 text-left transition-colors hover:bg-white/5 disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none"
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
