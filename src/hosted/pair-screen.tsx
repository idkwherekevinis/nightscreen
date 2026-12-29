import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { hasDrafts } from "@/hooks/use-draft"
import { formatCountdown, useNow } from "@/hooks/use-now"
import type { Connection, ConnectionController } from "./connection"
import { createPairing, type Pairing } from "./pairing"
import { Actions, Body, Column, Heading, linkClass, mainButtonClass, MatchCode } from "./screen"
import { useStore } from "./store"

/** First pairing, and pairing again after this browser was disconnected. */
export function PairScreen({
  state,
  base,
  connection,
}: {
  state: Connection
  base: string
  connection: ConnectionController
}) {
  const [pairing] = useState(() =>
    createPairing({
      base,
      onPaired: (token) => connection.paired(token),
      onUnreachable: () => void connection.lookAgain(),
    }),
  )
  useEffect(() => () => pairing.stop(), [pairing])
  const now = useStore(pairing.store)

  return (
    <PairView
      now={now}
      again={state.view === "pair-again"}
      base={base}
      byUser={state.byUser}
      onStart={() => void pairing.start()}
    />
  )
}

export function PairView({
  now,
  again,
  base,
  byUser,
  onStart,
}: {
  now: Pairing
  again: boolean
  base: string
  byUser: boolean
  onStart: () => void
}) {
  const localLink = (
    <a className="text-[var(--ns-link)] underline underline-offset-4" href={base} target="_blank" rel="noreferrer">
      {base.replace("http://", "")}
    </a>
  )
  switch (now.step) {
    case "connect":
      return (
        <Column>
          <Heading focus={byUser}>{again ? "Connect to Nightscreen again" : "Connect to Nightscreen"}</Heading>
          <Body>
            {again
              ? "This browser's connection is no longer valid. Connect again to continue. Your shelf is still on this computer."
              : "This browser will control Nightscreen on this computer. You only need to do this once."}
          </Body>
          {again && hasDrafts() ? <Body>Your unsaved changes are kept on this page.</Body> : null}
          <Button className={mainButtonClass} disabled={now.busy} onClick={onStart}>
            {now.busy ? "Connecting…" : again ? "Connect again" : "Connect"}
          </Button>
        </Column>
      )
    case "waiting":
      return (
        <Column>
          <Heading focus>Approve on this computer</Heading>
          <MatchCode code={now.match} />
          {now.blocked ? (
            <p role="status">Your browser blocked the window. Open {localLink} to approve.</p>
          ) : (
            <>
              <p role="status" className="text-sm text-[var(--ns-muted)]">
                Approve it in the small window if the code there is the same.
              </p>
              <a className={linkClass} href={base} target="_blank" rel="noreferrer">
                Don&apos;t see the window? Open {base.replace("http://", "")}
              </a>
            </>
          )}
        </Column>
      )
    case "limited":
      return <LimitedStep until={now.until} again={again} onStart={onStart} />
    case "ended":
      return (
        <Column>
          <Heading focus>{again ? "Connect again" : "Connect to Nightscreen"}</Heading>
          <p role="alert">That wasn&apos;t approved in time, or it was declined.</p>
          <Button className={mainButtonClass} onClick={onStart}>
            {again ? "Connect again" : "Connect"}
          </Button>
        </Column>
      )
    case "refused":
      return (
        <Column>
          <Heading focus>{again ? "Connect again" : "Connect to Nightscreen"}</Heading>
          <p role="alert">This Nightscreen didn&apos;t accept the connection.</p>
          <Actions>
            <Button className={mainButtonClass} onClick={onStart}>
              Try again
            </Button>
            <a className={linkClass} href={`${base}/local`}>
              Open it on your computer instead
            </a>
          </Actions>
        </Column>
      )
  }
}

function LimitedStep({ until, again, onStart }: { until: number; again: boolean; onStart: () => void }) {
  const left = until - useNow()
  const waiting = left > 0
  return (
    <Column>
      <Heading focus>{again ? "Connect again" : "Connect to Nightscreen"}</Heading>
      <p role="status">{waiting ? "Too many tries. Wait a little." : "You can try again now."}</p>
      <Button className={mainButtonClass} disabled={waiting} onClick={onStart}>
        {waiting ? <span className="tabular-nums">Try again in {formatCountdown(left)}</span> : "Connect"}
      </Button>
    </Column>
  )
}
