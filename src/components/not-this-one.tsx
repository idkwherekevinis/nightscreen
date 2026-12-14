"use client"

import { useEffect, useId, useRef, useState, useTransition } from "react"
import { Ban, EyeOff, PowerOff, SkipForward } from "lucide-react"
import { Button } from "@/components/ui/button"
import type { AppStore } from "@/lib/types"

type Choice = "skip" | "never" | "drop-show"

const CHOICES: { action: Choice; label: string; hint: string; icon: typeof SkipForward }[] = [
  { action: "skip", label: "Skip", hint: "Play something else; this one doesn't count as watched", icon: SkipForward },
  { action: "never", label: "Never this episode", hint: "Never pick this episode again", icon: EyeOff },
  { action: "drop-show", label: "Turn off show", hint: "Turn this show off on the shelf", icon: PowerOff },
]

/**
 * "Not this one": a key that opens three ways out of the episode that's on.
 * The episode id goes with the request, so a tap that lands after the
 * episode changed is refused instead of hitting the new one.
 */
export function NotThisOne({
  episodeId,
  isFilm = false,
  disabled = false,
  remote = false,
  onStore,
  onError,
}: {
  episodeId: string
  /** A film has no "episode" to exclude: Never then turns it off. */
  isFilm?: boolean
  disabled?: boolean
  /** Big phone-remote keys instead of panel buttons. */
  remote?: boolean
  onStore: (store: AppStore) => void
  onError: (message: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [pending, startTransition] = useTransition()
  const groupId = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const first = useRef<HTMLButtonElement>(null)

  // Move focus into the choices when they open, so the keyboard follows.
  useEffect(() => {
    if (open) first.current?.focus()
  }, [open])

  // A new episode closes the choices: they were about the old one.
  const [shownFor, setShownFor] = useState(episodeId)
  if (shownFor !== episodeId) {
    setShownFor(episodeId)
    setOpen(false)
  }

  function close() {
    setOpen(false)
    trigger.current?.focus()
  }

  function choose(action: Choice) {
    startTransition(async () => {
      try {
        const res = await fetch("/api/tv", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, episodeId }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || "Couldn't do that")
        onStore(data as AppStore)
        setOpen(false)
      } catch (err) {
        onError(err instanceof Error ? err.message : "Couldn't do that")
      }
    })
  }

  const choices = isFilm ? CHOICES.filter((c) => c.action !== "never") : CHOICES
  const busy = disabled || pending
  const keyClass = "ns-key min-h-14 gap-2 px-2 text-xs whitespace-normal text-center leading-tight"

  return (
    <div
      className="space-y-3"
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation()
          close()
        }
      }}
    >
      {remote ? (
        <button
          ref={trigger}
          type="button"
          className={`ns-key h-14 w-full gap-2 whitespace-nowrap px-3 text-sm ${open ? "border-[var(--ns-hot)]" : ""}`}
          aria-expanded={open}
          aria-controls={groupId}
          disabled={busy}
          onClick={() => (open ? close() : setOpen(true))}
        >
          <Ban className="size-5 shrink-0" aria-hidden /> Not this one
        </button>
      ) : (
        <Button
          ref={trigger}
          size="lg"
          variant="outline"
          aria-expanded={open}
          aria-controls={groupId}
          disabled={busy}
          onClick={() => (open ? close() : setOpen(true))}
        >
          <Ban /> Not this one
        </Button>
      )}
      {open ? (
        <div
          id={groupId}
          role="group"
          aria-label="Not this one"
          className={remote ? "grid grid-cols-3 gap-2" : "flex flex-wrap gap-2"}
        >
          {choices.map(({ action, label, hint, icon: Icon }, index) =>
            remote ? (
              <button
                key={action}
                ref={index === 0 ? first : undefined}
                type="button"
                className={`${keyClass} flex-col ${action === "skip" ? "ns-key-hot" : ""}`}
                title={hint}
                disabled={busy}
                onClick={() => choose(action)}
              >
                <Icon className="size-5 shrink-0" aria-hidden />
                {label}
              </button>
            ) : (
              <Button
                key={action}
                ref={index === 0 ? first : undefined}
                size="sm"
                variant={action === "skip" ? "default" : action === "drop-show" ? "destructive" : "outline"}
                title={hint}
                disabled={busy}
                onClick={() => choose(action)}
              >
                <Icon aria-hidden /> {label}
              </Button>
            ),
          )}
          {!remote ? (
            <Button size="sm" variant="ghost" disabled={pending} onClick={close}>
              Cancel
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
