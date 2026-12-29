"use client"

import { useEffect, useState } from "react"
import { createApproveCard, type Card } from "@/components/approve-card"
import { Button } from "@/components/ui/button"
import { Column, HOSTED_HOST, HOSTED_URL, keyClass, mainButtonClass, MatchCode } from "@/hosted/screen"
import { useStore } from "@/hosted/store"

export function ConnectScreen() {
  const [card] = useState(createApproveCard)
  const now = useStore(card.store)

  useEffect(() => {
    const controller = new AbortController()
    void card.follow(controller.signal)
    return () => controller.abort()
  }, [card])

  return <ConnectView card={now} onApprove={() => void card.approve()} onDecline={() => void card.decline()} />
}

export function ConnectView({
  card,
  onApprove,
  onDecline,
}: {
  card: Card
  onApprove: () => void
  onDecline: () => void
}) {
  if (card.step === "looking") return <Column themeToggle={false} />
  const link = (
    <a className="text-[var(--ns-link)] underline underline-offset-4" href={HOSTED_URL} target="_blank" rel="noreferrer">
      {HOSTED_HOST}
    </a>
  )

  return (
    <Column themeToggle={false}>
      <div className="flex flex-col items-center gap-5 py-6 text-center">
        {card.step === "request" ? (
          // Keyed by the version, so a newer request fades in too.
          <div key={card.version} className="flex flex-col items-center gap-5 transition-opacity duration-300 starting:opacity-0">
            <p>{card.host} wants to connect</p>
            <MatchCode code={card.match} />
            <p className="text-[var(--ns-muted)]">Check that the site shows the same code.</p>
            <Button className={mainButtonClass} disabled={card.busy} onClick={onApprove}>
              approve
            </Button>
            <button type="button" className={keyClass} disabled={card.busy} onClick={onDecline}>
              not me
            </button>
            {card.failed ? (
              <p role="alert" className="text-[var(--ns-warn)]">
                That didn&apos;t work. Try again.
              </p>
            ) : null}
          </div>
        ) : card.step === "approved" ? (
          <p>approved, finishing on {link}</p>
        ) : card.step === "expired" ? (
          <p role="alert">That request expired. Try again from {link}</p>
        ) : card.step === "leaving" ? (
          <p>Opening {link}</p>
        ) : (
          <p>open {link} to connect</p>
        )}
      </div>
    </Column>
  )
}
