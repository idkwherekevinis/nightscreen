"use client"

import { useRef, useState, useTransition } from "react"
import { Moon } from "lucide-react"
import { usePoll } from "@/hooks/use-poll"
import type { AppStore, SleepTimer as SleepState } from "@/lib/types"

type Choice = { label: string; value: number | "episode" | null }

const CHOICES: Choice[] = [
  { label: "Off", value: null },
  { label: "This episode", value: "episode" },
  { label: "30 min", value: 30 },
  { label: "1 hr", value: 60 },
  { label: "2 hr", value: 120 },
]

function remaining(at: string, now: number): string {
  const ms = Math.max(0, Date.parse(at) - now)
  const totalMin = Math.ceil(ms / 60_000)
  const h = Math.floor(totalMin / 60)
  const m = totalMin % 60
  if (h > 0) return m > 0 ? `${h} hr ${m} min` : `${h} hr`
  return `${m} min`
}

export function describeSleep(sleep: SleepState | undefined, now: number): string {
  if (sleep?.afterEpisode) return "Stops when this episode ends"
  if (sleep?.at) return `Stops in ${remaining(sleep.at, now)}`
  return "Off"
}

/** Sleep timer controls, shared by the panel and the phone remote. */
export function SleepTimer({
  sleep,
  running,
  onStore,
  onError,
  compact = false,
}: {
  sleep: SleepState | undefined
  running: boolean
  onStore: (store: AppStore) => void
  onError: (message: string) => void
  compact?: boolean
}) {
  const [pending, startTransition] = useTransition()
  const [now, setNow] = useState<number | null>(null)
  // The chip picked here, tied to the stop time it produced, so "1 hr" stays
  // lit while that timer runs even though less than an hour is left.
  const [picked, setPicked] = useState<{ minutes: number; at: string } | null>(null)
  const chips = useRef<(HTMLButtonElement | null)[]>([])

  usePoll(() => setNow(Date.now()), 15_000)

  function choose(value: Choice["value"]) {
    startTransition(async () => {
      try {
        const res = await fetch("/api/tv", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "sleep", value }),
        })
        const data = await res.json()
        if (!res.ok) throw new Error(data.error || "Couldn't set the sleep timer")
        const next = data as AppStore
        const at = next.runtime?.sleep?.at
        setPicked(typeof value === "number" && at ? { minutes: value, at } : null)
        onStore(next)
      } catch (err) {
        onError(err instanceof Error ? err.message : "Couldn't set the sleep timer")
      }
    })
  }

  const active = activeChoice(sleep, picked, now)
  const enabledIndexes = CHOICES.map((c, i) => (pending || (!running && c.value !== null) ? -1 : i)).filter(
    (i) => i >= 0,
  )
  const selectedIndex = CHOICES.findIndex((c) => c.value === active)
  const tabStop = enabledIndexes.includes(selectedIndex) ? selectedIndex : (enabledIndexes[0] ?? -1)

  function onKeyDown(event: React.KeyboardEvent, index: number) {
    const step =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? -1
          : 0
    if (!step || enabledIndexes.length === 0) return
    event.preventDefault()
    const at = enabledIndexes.indexOf(index)
    const next = enabledIndexes[(at + step + enabledIndexes.length) % enabledIndexes.length]
    chips.current[next]?.focus()
  }

  return (
    <div className={compact ? "space-y-2" : "space-y-3"}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <Moon className="size-4 text-[var(--ns-muted)]" aria-hidden />
        <span className="whitespace-nowrap font-medium text-[var(--ns-ink)]">Sleep timer</span>
        <span className="text-[var(--ns-muted)]">
          · {now == null ? "…" : describeSleep(sleep, now)}
        </span>
      </div>
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Sleep timer">
        {CHOICES.map((choice, index) => {
          const selected = choice.value === active
          return (
            <button
              key={choice.label}
              ref={(el) => {
                chips.current[index] = el
              }}
              type="button"
              role="radio"
              aria-checked={selected}
              tabIndex={index === tabStop ? 0 : -1}
              disabled={pending || (!running && choice.value !== null)}
              onClick={() => {
                if (!selected) choose(choice.value)
              }}
              onKeyDown={(e) => onKeyDown(e, index)}
              className={`border-2 text-xs transition-colors motion-reduce:transition-none disabled:cursor-not-allowed disabled:border-dashed disabled:text-[var(--ns-line-strong)] ${
                compact ? "min-h-11 px-4" : "px-3 py-1"
              } ${
                selected
                  ? "border-[var(--ns-hot)] bg-[var(--ns-hot)] text-[var(--ns-on-hot)]"
                  : "border-[var(--input)] text-[var(--ns-ink)] hover:bg-white/5"
              }`}
            >
              {choice.label}
            </button>
          )
        })}
      </div>
      {!running && !compact ? (
        <p className="text-xs text-[var(--ns-muted)]">Start TV mode to set a timer.</p>
      ) : null}
    </div>
  )
}

/** Which chip a timer matches: the one picked here, else the nearest fit. */
function activeChoice(
  sleep: SleepState | undefined,
  picked: { minutes: number; at: string } | null,
  now: number | null,
): Choice["value"] {
  if (sleep?.afterEpisode) return "episode"
  if (!sleep?.at) return null
  if (picked && picked.at === sleep.at) return picked.minutes
  // Set from another screen: light the smallest chip that covers what's left.
  const left = now == null ? 0 : Math.max(0, Date.parse(sleep.at) - now) / 60_000
  const minutes = CHOICES.flatMap((c) => (typeof c.value === "number" ? [c.value] : []))
  return minutes.find((m) => m >= left - 0.5) ?? minutes[minutes.length - 1]
}
