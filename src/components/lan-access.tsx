"use client"

import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { usePaused, useSession } from "@/components/session"
import { ToggleRow } from "@/components/toggle-row"
import { apiErrorMessage, apiFetch } from "@/lib/api"

type Access = { lan: boolean; pinSet: boolean; canChange: boolean; addresses: string[] }

async function call(method: string, body?: unknown): Promise<Access> {
  const res = await apiFetch("/api/access", {
    method,
    cache: "no-store",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = (await res.json().catch(() => ({}))) as Partial<Access> & { error?: string }
  if (!res.ok) throw new Error(apiErrorMessage(data, `Request failed (${res.status})`))
  return data as Access
}

/** Turns the phone remote on the Wi-Fi on or off, and sets the PIN it asks for. */
export function LanAccess() {
  const [access, setAccess] = useState<Access | null>(null)
  const [pin, setPin] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const epoch = useSession()?.epoch
  useEffect(() => {
    call("GET")
      .then((next) => {
        setAccess(next)
        setError(null)
      })
      .catch((err: unknown) => setError(String(err)))
  }, [epoch])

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

  const paused = usePaused()
  const disabled = busy || !access?.canChange
  const typed = pin.trim()

  return (
    <div className="ns-panel space-y-4 p-5 md:p-6">
      <div>
        <h3 className="ns-title">Wi-Fi access</h3>
        <p className="text-sm text-[var(--ns-muted)]">
          Turn on Wi-Fi access to use the remote on your phone. Enter your PIN on the phone
          to unlock the remote and dashboard.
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
        <Button type="submit" disabled={disabled || paused || !typed}>
          {access?.pinSet ? "Change PIN" : "Set PIN"}
        </Button>
      </form>
      {access?.lan && access.addresses.length > 0 ? (
        <p className="text-xs text-[var(--ns-muted)]">
          The desktop app applies a change in a few seconds; with the{" "}
          <code className="font-mono text-[var(--ns-ink)]">anime</code> command, restart it.
        </p>
      ) : null}
      {access && !access.canChange ? (
        <p className="text-xs text-[var(--ns-muted)]">
          This can only be changed from the Nightscreen window on the computer it runs on.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-[var(--ns-warn)]">
          {error}
        </p>
      ) : null}
    </div>
  )
}
