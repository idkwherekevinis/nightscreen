import { useEffect, useId, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { hasDrafts } from "@/hooks/use-draft"
import { formatCountdown, useNow } from "@/hooks/use-now"
import type { Connection, ConnectionController } from "./connection"
import { CODE_LENGTH, createPairing, normalizeCode, type Pairing, type PairingController } from "./pairing"
import { Actions, Body, Column, Heading, linkClass, mainButtonClass } from "./screen"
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
  const again = state.view === "pair-again"
  const [pairing] = useState(() =>
    createPairing({
      base,
      onPaired: (token) => connection.paired(token),
      onUnreachable: () => void connection.lookAgain(),
    }),
  )
  useEffect(() => pairing.listen(), [pairing])
  const now = useStore(pairing.store)

  switch (now.step) {
    case "connect":
      return (
        <Column>
          <Heading focus={state.byUser}>{again ? "Connect to Nightscreen again" : "Connect to Nightscreen"}</Heading>
          <Body>
            {again
              ? "This browser's connection is no longer valid. Connect again to continue. Your shelf is still on this computer."
              : "This browser will control Nightscreen on this computer. You only need to do this once."}
          </Body>
          {again && hasDrafts() ? <Body>Your unsaved changes are kept on this page.</Body> : null}
          <Button className={mainButtonClass} disabled={now.busy} onClick={() => void pairing.start()}>
            {now.busy ? "Connecting…" : again ? "Connect again" : "Connect"}
          </Button>
        </Column>
      )
    case "code":
      return <CodeStep now={now} pairing={pairing} again={again} base={base} />
    case "limited":
      return <LimitedStep until={now.until} pairing={pairing} again={again} />
    case "expired":
      return (
        <Column>
          <Heading focus>{again ? "Connect again" : "Enter the code"}</Heading>
          <p role="alert">{now.early ? "That code is no longer valid." : "That code expired."}</p>
          <Button className={mainButtonClass} onClick={() => void pairing.start()}>
            Get a new code
          </Button>
        </Column>
      )
    case "refused":
      return (
        <Column>
          <Heading focus>{again ? "Connect again" : "Connect to Nightscreen"}</Heading>
          <p role="alert">This Nightscreen didn&apos;t accept the connection.</p>
          <Actions>
            <Button className={mainButtonClass} onClick={() => void pairing.start()}>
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

function CodeStep({
  now,
  pairing,
  again,
  base,
}: {
  now: Extract<Pairing, { step: "code" }>
  pairing: PairingController
  again: boolean
  base: string
}) {
  const [text, setText] = useState("")
  const field = useRef<HTMLInputElement>(null)
  const id = useId()
  const left = now.expiresAt - useNow()
  const complete = normalizeCode(text).length === CODE_LENGTH

  // A newer code makes what was typed useless; a wrong one is worth fixing.
  const [seenId, setSeenId] = useState(now.id)
  if (seenId !== now.id) {
    setSeenId(now.id)
    setText("")
  }
  useEffect(() => {
    field.current?.focus()
    field.current?.select()
  }, [now.tries, now.id])

  const expired = left <= 0
  useEffect(() => {
    if (expired) pairing.expire()
  }, [expired, pairing])

  const message =
    now.note === "mismatch"
      ? "That code didn't match."
      : now.note === "replaced"
        ? "A newer code was requested. Use the one on screen now."
        : null

  return (
    <Column>
      <Heading focus={false}>{again ? "Connect again" : "Enter the code"}</Heading>
      <Body>
        <label htmlFor={id}>The code is on your Nightscreen screen.</label>
      </Body>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault()
          if (complete) void pairing.confirm(text)
        }}
      >
        <Input
          id={id}
          ref={field}
          value={text}
          // Not disabled while checking: that would drop the focus and selection.
          readOnly={now.busy}
          autoFocus
          autoComplete="one-time-code"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          // Room for a pasted code with spaces or a hyphen.
          maxLength={12}
          aria-invalid={now.note === "mismatch" || undefined}
          aria-describedby={`${id}-message`}
          className="h-16 text-center font-mono text-3xl uppercase tracking-[0.3em] md:text-3xl"
          onChange={(e) => setText(e.target.value)}
        />
        <div id={`${id}-message`} className="flex flex-wrap justify-between gap-x-4 gap-y-1">
          <span role="status" className={now.note === "mismatch" ? "text-[var(--ns-warn)]" : undefined}>
            {message}
          </span>
          <span className="tabular-nums text-[var(--ns-muted)]" aria-live="off">
            Expires in {formatCountdown(left)}
          </span>
        </div>
        <Actions>
          <Button type="submit" className={mainButtonClass} disabled={!complete || now.busy}>
            {now.busy ? "Connecting…" : "Connect"}
          </Button>
          <a className={linkClass} href={base} target="_blank" rel="noreferrer">
            Don&apos;t see a code? Open Nightscreen
          </a>
        </Actions>
      </form>
    </Column>
  )
}

function LimitedStep({ until, pairing, again }: { until: number; pairing: PairingController; again: boolean }) {
  const left = until - useNow()
  const waiting = left > 0
  return (
    <Column>
      <Heading focus>{again ? "Connect again" : "Enter the code"}</Heading>
      <Input
        disabled
        aria-label="Code"
        className="h-16 text-center font-mono text-3xl uppercase tracking-[0.3em] md:text-3xl"
      />
      <p role="status">{waiting ? "Too many tries. Wait a minute." : "You can try again now."}</p>
      <Button className={mainButtonClass} disabled={waiting} onClick={() => void pairing.start()}>
        {waiting ? <span className="tabular-nums">Try again in {formatCountdown(left)}</span> : "Get a new code"}
      </Button>
    </Column>
  )
}
