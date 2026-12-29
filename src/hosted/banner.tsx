import type { ReactNode } from "react"
import { WifiOff } from "lucide-react"
import { hasDrafts } from "@/hooks/use-draft"
import { InstallCommands } from "./commands"
import type { Connection, ConnectionController } from "./connection"
import { DEFAULT_PORT } from "./local-server"
import { Disclosure, HOSTED_HOST, keyClass } from "./screen"
import { reloadSite, reloadedInVain } from "./screens"
import type { Write } from "./writes"

const linkClass = "text-[var(--ns-link)] underline underline-offset-4 disabled:opacity-50 max-sm:min-h-11"

/** The one quiet message over the dashboard. Null when all is well. */
export function banner(state: Connection, writes: Write[], connection: ConnectionController): ReactNode {
  const open = writes.filter((write) => write.state !== "sending")
  if (state.link === "ok" && open.length === 0) return null
  return (
    <div
      role="status"
      className="mt-4 space-y-3 rounded-xl border border-[var(--ns-line)] bg-[var(--ns-panel)] px-4 py-3 text-sm text-[var(--ns-ink)]"
    >
      <LinkMessage state={state} connection={connection} />
      {open.map((write) => (
        <WriteMessage key={write.key} write={write} reachable={isUp(state)} connection={connection} />
      ))}
    </div>
  )
}

const isUp = ({ link }: Connection) => link === "ok" || link === "restored"

function LinkMessage({ state, connection }: { state: Connection; connection: ConnectionController }) {
  const drafts = hasDrafts()
  const retry = (
    <button type="button" className={keyClass} disabled={state.checking} onClick={() => void connection.retry()}>
      {state.checking ? "Checking…" : "Retry"}
    </button>
  )
  switch (state.link) {
    case "ok":
      return null
    case "restored":
      return <p>Connected again.</p>
    case "lost":
      return (
        <>
          <Row
            icon={<WifiOff className="mt-0.5 size-4 shrink-0" aria-hidden />}
            title={
              state.longLost ? "Still can't reach Nightscreen." : "Lost connection to Nightscreen. Reconnecting…"
            }
            action={retry}
          >
            {state.longLost
              ? "Start it on this computer. This page will reconnect when it's running."
              : "Start Nightscreen again if you closed it. Your saved shelf and settings are safe."}
            {drafts ? " Unsaved changes are still here." : ""}
          </Row>
          {state.longLost ? (
            <Disclosure label="Show install commands">
              <InstallCommands />
            </Disclosure>
          ) : null}
        </>
      )
    case "blocked":
      return (
        <Row
          icon={<WifiOff className="mt-0.5 size-4 shrink-0" aria-hidden />}
          title="Your browser is blocking Nightscreen."
          action={retry}
        >
          Allow {HOSTED_HOST} to access apps and devices on this computer in your browser&apos;s site settings.
          {state.retryFailed ? " Still can't connect. " : " "}
          <a className={linkClass} href={`${state.found?.base ?? `http://localhost:${DEFAULT_PORT}`}/local`}>
            Open Nightscreen directly
          </a>
        </Row>
      )
    case "outdated":
      return (
        <Row
          title="This page is out of date."
          action={
            <button type="button" className={keyClass} onClick={reloadSite}>
              Reload
            </button>
          }
        >
          {reloadedInVain()
            ? "The new page hasn't loaded yet. Try again in a minute."
            : drafts
              ? "Your unsaved changes are kept here. Copy anything you need before reloading."
              : "Reload it to use Nightscreen."}
        </Row>
      )
  }
}

function Row(props: { icon?: ReactNode; title: string; action: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 gap-2">
        {props.icon}
        <div className="min-w-0">
          <p className="font-medium">{props.title}</p>
          <p className="text-[var(--ns-muted)]">{props.children}</p>
        </div>
      </div>
      <div className="shrink-0">{props.action}</div>
    </div>
  )
}

const WRITE_TEXT: Record<Exclude<Write["state"], "sending">, string> = {
  unconfirmed: "Couldn't confirm that saved.",
  checking: "Couldn't confirm that saved.",
  running: "Nightscreen is still working on that.",
  unknown: "Check whether this change went through before trying again.",
  failed: "That didn't save.",
  saved: "That did save.",
}

function WriteMessage({
  write,
  reachable,
  connection,
}: {
  write: Write
  reachable: boolean
  connection: ConnectionController
}) {
  if (write.state === "sending") return null
  const canCheck = write.state === "unconfirmed" || write.state === "checking" || write.state === "running"
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span>
        <span className="text-[var(--ns-muted)]">{write.label}:</span> {WRITE_TEXT[write.state]}{" "}
        {write.state === "failed" ? write.message : null}
      </span>
      {canCheck ? (
        <button
          type="button"
          className={linkClass}
          disabled={!reachable || write.state === "checking"}
          onClick={() => void connection.checkWrite(write.key)}
        >
          {write.state === "checking" ? "Checking…" : "Check again"}
        </button>
      ) : (
        <button type="button" className={linkClass} onClick={() => connection.writes.remove(write.key)}>
          Dismiss
        </button>
      )}
    </p>
  )
}
