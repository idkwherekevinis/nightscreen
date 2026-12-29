"use client"

import { useEffect, useState } from "react"
import { PairingCode, follow } from "@/components/pairing-overlay"
import { formatCountdown, useNow } from "@/hooks/use-now"
import { Column, HOSTED_HOST, HOSTED_URL } from "@/hosted/screen"
import type { PendingPairingResponse } from "@/lib/local-api-contract"

export function shouldOpenSite(next: PendingPairingResponse, onLoad: boolean): boolean {
  return next.pairedBrowsers > 0 && (next.state === "paired" || (onLoad && next.state !== "pending"))
}

export function ConnectScreen() {
  const [now, setNow] = useState<PendingPairingResponse | "opening" | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    let onLoad = true
    void follow(controller.signal, (next) => {
      const open = shouldOpenSite(next, onLoad)
      onLoad = false
      setNow(open ? "opening" : next)
      // replace, so Back doesn't bounce straight here again.
      if (open) window.location.replace(HOSTED_URL)
    })
    return () => controller.abort()
  }, [])

  return now === null ? <Column /> : <ConnectView now={now} />
}

export function ConnectView({ now }: { now: PendingPairingResponse | "opening" }) {
  const time = useNow()
  const code = now !== "opening" && now.state === "pending" ? now : null
  const left = code ? Date.parse(code.expiresAt) - time : 0
  const link = (
    <a className="text-[var(--ns-link)] underline underline-offset-4" href={HOSTED_URL} target="_blank" rel="noreferrer">
      {HOSTED_HOST}
    </a>
  )

  return (
    <Column>
      <div className="flex flex-col items-center gap-5 py-6 text-center">
        {code && left > 0 ? (
          // Keyed by the code, so a replacement fades in too.
          <div key={code.code} className="flex flex-col items-center gap-5 transition-opacity duration-300 starting:opacity-0">
            <p>Enter this code at {link}</p>
            <PairingCode code={code.code} />
            <p className="tabular-nums text-[var(--ns-muted)]" aria-live="off">
              Expires in {formatCountdown(left)}
            </p>
          </div>
        ) : now === "opening" ? (
          <p>Opening {link}</p>
        ) : (
          <p>open {link} to connect</p>
        )}
      </div>
    </Column>
  )
}
