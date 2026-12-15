"use client"

import { useId, useState, useTransition } from "react"
import { LockKeyhole } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ThemeToggle } from "@/components/theme-toggle"
import { safeNextPath } from "@/lib/locked"

export function UnlockForm({ next }: { next: string }) {
  const [pin, setPin] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()
  const errorId = useId()

  return (
    <main className="relative mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center gap-6 px-6">
      <div className="space-y-2">
        <p className="ns-kicker">Nightscreen</p>
        <h1 className="ns-wordmark text-4xl">Enter the PIN</h1>
        <p className="text-sm text-[var(--ns-muted)]">
          This Nightscreen asks for a PIN before anyone can control it.
        </p>
      </div>
      <form
        className="space-y-3"
        onSubmit={(e) => {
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
              setError("Couldn't reach Nightscreen. Is it still running?")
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
        }}
      >
        <Input
          type="password"
          inputMode="numeric"
          autoComplete="current-password"
          autoFocus
          aria-label="PIN"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          value={pin}
          onChange={(e) => setPin(e.target.value)}
        />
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
