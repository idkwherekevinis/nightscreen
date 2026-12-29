"use client"

import { useEffect, useRef, useState } from "react"
import { formatCountdown, useNow } from "@/hooks/use-now"
import type { PendingPairingResponse } from "@/lib/local-api-contract"

export type PendingCode = Extract<PendingPairingResponse, { state: "pending" }>

const PENDING_URL = "/api/pairing/pending"
const WAIT_SECONDS = 25
const FIRST_RETRY_MS = 2000
const MAX_RETRY_MS = 60_000

/**
 * Shows the code a browser needs to connect from the hosted site. Local
 * dashboard only (the desktop window included): the code must never reach the
 * site itself. It opens, changes and closes by following the server.
 */
export function PairingOverlay() {
  const [code, setCode] = useState<PendingCode | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    void follow(controller.signal, (next) => setCode(next.state === "pending" ? next : null))
    return () => controller.abort()
  }, [])

  // The version changes with every code, so a new one starts a fresh card.
  return code ? <CodeCard key={code.version} code={code} onClose={() => setCode(null)} /> : null
}

/**
 * Long-polls for as long as the page is open, hidden tabs too: the visitor is
 * usually on the hosted tab when the code arrives.
 */
export async function follow(signal: AbortSignal, onChange: (next: PendingPairingResponse) => void) {
  let since: string | null = null
  let seen: string | null = null
  let retry = FIRST_RETRY_MS
  while (!signal.aborted) {
    try {
      const query: string = since === null ? "" : `?since=${encodeURIComponent(since)}&wait=${WAIT_SECONDS}`
      const res = await fetch(PENDING_URL + query, {
        cache: "no-store",
        // A little longer than the server holds it, in case it never answers.
        signal: AbortSignal.any([signal, AbortSignal.timeout((WAIT_SECONDS + 10) * 1000)]),
      })
      if (!res.ok) throw new Error("No pairing here")
      const next = (await res.json()) as PendingPairingResponse
      if (signal.aborted) return
      retry = FIRST_RETRY_MS
      if (next.version !== seen) onChange(next)
      since = seen = next.version
    } catch {
      // Not running, or too old to pair: ask less and less often.
      since = null
      await waitOrReturn(retry)
      retry = Math.min(retry * 2, MAX_RETRY_MS)
    }
  }
}

/** Waits, but no longer than until someone comes back to this tab. */
function waitOrReturn(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      document.removeEventListener("visibilitychange", onVisible)
      resolve()
    }
    const onVisible = () => {
      if (!document.hidden) done()
    }
    const timer = setTimeout(done, ms)
    document.addEventListener("visibilitychange", onVisible)
  })
}

function CodeCard({ code, onClose }: { code: PendingCode; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [cancelling, setCancelling] = useState(false)
  const [failed, setFailed] = useState(false)
  const left = Date.parse(code.expiresAt) - useNow()
  const expired = left <= 0

  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  useEffect(() => {
    if (expired) onClose()
  }, [expired, onClose])

  async function cancel() {
    setCancelling(true)
    setFailed(false)
    try {
      const res = await fetch(PENDING_URL, { method: "DELETE" })
      if (!res.ok) throw new Error("Couldn't cancel")
      onClose()
    } catch {
      setFailed(true)
      setCancelling(false)
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby="pairing-title"
      className="ns-drawer ns-drawer-card"
      onCancel={(e) => {
        // Escape means the same as the link, so the code stops working too.
        e.preventDefault()
        void cancel()
      }}
    >
      <div className="flex flex-col items-center gap-5 px-5 py-10 text-center">
        <p id="pairing-title" className="text-sm text-[var(--ns-muted)]">
          Enter this code on <span className="text-[var(--ns-ink)]">{new URL(code.origin).host}</span>
        </p>
        <PairingCode code={code.code} />
        <p className="text-sm tabular-nums text-[var(--ns-muted)]">Expires in {formatCountdown(left)}</p>
        <button
          type="button"
          className="py-1 text-sm text-[var(--ns-link)] underline underline-offset-4 disabled:opacity-50"
          disabled={cancelling}
          onClick={() => void cancel()}
        >
          Cancel
        </button>
        {failed ? (
          <p role="alert" className="text-sm text-[var(--ns-warn)]">
            Couldn&apos;t cancel. The code stops working when the time runs out.
          </p>
        ) : null}
      </div>
    </dialog>
  )
}

export function PairingCode({ code }: { code: string }) {
  return (
    <p
      className="flex gap-[0.35em] tabular-nums text-[clamp(2.75rem,13vw,4.5rem)] leading-none tracking-[0.08em]"
      aria-label={[...code].join(" ")}
    >
      <span>{code.slice(0, 3)}</span>
      <span>{code.slice(3)}</span>
    </p>
  )
}
