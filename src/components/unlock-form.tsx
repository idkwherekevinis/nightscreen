"use client"

import { useId, useState, useTransition, type ChangeEvent, type FormEvent } from "react"
import { LockKeyhole } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ThemeToggle } from "@/components/theme-toggle"
import { Logo } from "@/components/logo"
import { SERVER } from "@/lib/watch/state"
import "@/components/watch/unlock.css"
import { safeNextPath } from "@/lib/locked"

export function UnlockForm({ next }: { next: string }) {
  const [pin, setPin] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()
  const errorId = useId()
  // Arriving from /watch, possibly over Tailscale on a new device.
  const forWatch = /^\/watch(?:[?#]|$)/.test(next)

  function unlock(e: FormEvent) {
    e.preventDefault()
    setError(null)
    startTransition(async () => {
      let res: Response
      try {
        res = await fetch("/api/unlock", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pin }),
        })
      } catch {
        setError(forWatch ? `Can’t reach ${SERVER}` : "Couldn't reach Nightscreen. Is it still running?")
        return
      }
      if (res.ok) {
        // Checked again here: the page already does, but this is the
        // line that actually navigates.
        window.location.assign(safeNextPath(next))
        return
      }
      const data = await res.json().catch(() => ({}))
      setError(data.error || "That didn't work")
    })
  }

  const field = {
    type: "password",
    inputMode: "numeric",
    autoComplete: "current-password",
    autoFocus: true,
    "aria-invalid": error ? true : undefined,
    "aria-describedby": error ? errorId : undefined,
    value: pin,
    onChange: (e: ChangeEvent<HTMLInputElement>) => setPin(e.target.value),
  } as const

  if (forWatch) {
    return (
      <main className="w-pin">
        <div className="w-pin-inner">
          <div className="w-pin-brand">
            <Logo />
            <span className="ns-wordmark">
              Night<i>screen</i>
            </span>
          </div>
          <div className="w-pin-heading">
            <h1>Enter the PIN</h1>
            <p>Use the same PIN as the Nightscreen remote to watch from {SERVER} on this device.</p>
          </div>
          <form onSubmit={unlock}>
            <label htmlFor="pin">PIN</label>
            <input id="pin" maxLength={64} required {...field} />
            {error ? (
              <p id={errorId} className="w-pin-error" role="alert">
                {error}
              </p>
            ) : null}
            <button type="submit" className="ns-key ns-key-hl" disabled={pending}>
              <LockKeyhole aria-hidden />
              <span>Unlock</span>
            </button>
          </form>
          <p className="w-pin-foot">This device stays unlocked until the PIN on {SERVER} changes.</p>
        </div>
      </main>
    )
  }

  return (
    <main className="relative mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center gap-6 px-6 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
      <div className="space-y-2">
        <p className="ns-kicker">Nightscreen</p>
        <h1 className="ns-wordmark text-4xl">Enter the PIN</h1>
        <p className="text-sm text-[var(--ns-muted)]">
          This Nightscreen asks for a PIN before anyone can control it.
        </p>
      </div>
      <form className="space-y-3" onSubmit={unlock}>
        <Input aria-label="PIN" {...field} />
        <Button type="submit" className="w-full" disabled={pending || !pin}>
          <LockKeyhole /> Unlock
        </Button>
        {error ? (
          <p id={errorId} className="text-sm text-[var(--ns-warn)]" role="alert">
            {error}
          </p>
        ) : null}
      </form>
      <ThemeToggle />
    </main>
  )
}
