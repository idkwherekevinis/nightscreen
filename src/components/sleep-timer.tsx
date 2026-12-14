"use client"

import { useEffect, useState, useTransition } from "react"
import { Moon } from "lucide-react"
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
  return h > 0 ? `${h} hr ${m} min` : `${m} min`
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

  useEffect(() => {
    const tick = () => setNow(Date.now())
    const first = setTimeout(tick, 0)
    const id = setInterval(tick, 15_000)
    return () => {
      clearTimeout(first)
      clearInterval(id)
    }
  }, [])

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
        onStore(data as AppStore)
      } catch (err) {
        onError(err instanceof Error ? err.message : "Couldn't set the sleep timer")
      }
    })
  }

  const active: Choice["value"] = sleep?.afterEpisode ? "episode" : null
  return (
    <div className={compact ? "space-y-2" : "space-y-3"}>
      <div className="flex items-center gap-2 text-sm">
        <Moon className="size-4 text-[var(--ns-muted)]" />
        <span className="font-medium text-[var(--ns-ink)]">Sleep timer</span>
        <span className="text-[var(--ns-muted)]">
          · {now == null ? "…" : describeSleep(sleep, now)}
        </span>
      </div>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Sleep timer">
        {CHOICES.map((choice) => {
          const selected =
            choice.value === null
              ? !sleep?.at && !sleep?.afterEpisode
              : choice.value === active
          return (
            <button
              key={choice.label}
              type="button"
              aria-pressed={selected}
              disabled={pending || (!running && choice.value !== null)}
              onClick={() => choose(choice.value)}
              className={`rounded-full border px-3 py-1 text-xs transition-colors disabled:opacity-40 ${
                selected
                  ? "border-[var(--ns-mint)] bg-[var(--ns-mint)] text-[#062016]"
                  : "border-[var(--ns-line)] text-[var(--ns-ink)] hover:bg-white/5"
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
