"use client"

import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ToggleRow } from "@/components/toggle-row"

type Access = { lan: boolean; pinSet: boolean; canChange: boolean; addresses: string[] }

async function call(method: string, body?: unknown): Promise<Access> {
  const res = await fetch("/api/access", {
    method,
    cache: "no-store",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = (await res.json().catch(() => ({}))) as Partial<Access> & { error?: string }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`)
  return data as Access
}

/** Turns the phone remote on the Wi-Fi on or off, and sets the PIN it asks for. */
export function LanAccess() {
  const [access, setAccess] = useState<Access | null>(null)
  const [pin, setPin] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    call("GET").then(setAccess).catch((err: unknown) => setError(String(err)))
  }, [])

  async function save(patch: { lan?: boolean; pin?: string }) {
    setBusy(true)
    setError(null)
    try {
      setAccess(await call("PUT", patch))
      setPin("")
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const disabled = busy || !access?.canChange
  const typed = pin.trim()

  return (
    <div className="ns-panel space-y-4 p-5 md:p-6">
      <div>
        <h3 className="font-display text-3xl uppercase leading-none text-[var(--ns-ink)]">Phone remote</h3>
        <p className="text-sm text-[var(--ns-muted)]">
          Off, only this computer can open Nightscreen. On, other devices on your Wi-Fi can use the
          panel and the remote once they enter the PIN.
        </p>
      </div>
      <ToggleRow
        id="lan-access"
        label="Allow devices on my Wi-Fi"
        checked={access?.lan ?? false}
        disabled={disabled || (!access?.lan && !access?.pinSet && !typed)}
        onChange={(lan) => void save(lan && typed ? { lan, pin: typed } : { lan })}
      />
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (typed) void save({ pin: typed })
        }}
      >
        <Input
          type="password"
          inputMode="numeric"
          autoComplete="new-password"
          aria-label={access?.pinSet ? "New PIN" : "PIN"}
          placeholder={access?.pinSet ? "New PIN (6+ characters is safer)" : "Choose a PIN (6+ characters is safer)"}
          value={pin}
          disabled={disabled}
          onChange={(e) => setPin(e.target.value)}
        />
        <Button type="submit" disabled={disabled || !typed}>
          {access?.pinSet ? "Change PIN" : "Set PIN"}
        </Button>
      </form>
      {access?.lan && access.addresses.length > 0 ? (
        <p className="text-xs text-[var(--ns-muted)]">
          On your phone, open{" "}
          <code className="font-mono text-[var(--ns-ink)]">
            http://{access.addresses[0]}:{typeof window === "undefined" ? "" : window.location.port}/remote
          </code>
          . The desktop app applies a change in a few seconds; with the{" "}
          <code className="font-mono text-[var(--ns-ink)]">anime</code> command, restart it.
        </p>
      ) : null}
      {access && !access.canChange ? (
        <p className="text-xs text-[var(--ns-muted)]">
          This can only be changed from the Nightscreen window on the computer it runs on.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      ) : null}
    </div>
  )
}
