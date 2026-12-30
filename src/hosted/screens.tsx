import { useEffect, useState } from "react"
import { Command } from "@/components/install-guide"
import { Button } from "@/components/ui/button"
import { readApiError } from "@/lib/api"
import type { UpdateStatus } from "@/lib/local-api-contract"
import type { SetupOs } from "@/lib/setup-contract"
import { InstallCommands, UpdateCommands } from "./commands"
import type { Connection, ConnectionController } from "./connection"
import { CLIENT_API_VERSION, DEFAULT_PORT } from "./local-server"
import { readToken } from "./pairing-token"
import {
  Actions,
  Body,
  Column,
  Disclosure,
  HOSTED_HOST,
  HOSTED_URL,
  Heading,
  keyClass,
  linkClass,
  mainButtonClass,
} from "./screen"

type Props = { state: Connection; connection: ConnectionController }

const RELOADED_KEY = "nightscreen.reloaded-for-version"

export function PhoneScreen() {
  return (
    <Column>
      <Heading focus={false}>Open Nightscreen on your computer</Heading>
      <Body>Nightscreen runs on your computer. Open this address there.</Body>
      <Command label="Nightscreen" command={HOSTED_URL} shown={HOSTED_HOST} copyName="Copy the Nightscreen address" />
      <Body>
        To control what&apos;s playing from this device, use Phone remote on your computer. Both devices need to be on
        the same Wi-Fi.
      </Body>
    </Column>
  )
}

export function LookingScreen({ prompting }: { prompting: boolean }) {
  // Most visits find Nightscreen before this is worth reading.
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), 400)
    return () => clearTimeout(timer)
  }, [])
  if (!shown) return <Column />
  return (
    <Column>
      <p role="status">Looking for Nightscreen on this computer…</p>
      {prompting ? (
        <Body>
          Allow access if your browser asks. Nightscreen runs on this computer and your shelf stays here.
        </Body>
      ) : null}
    </Column>
  )
}

export function PromptScreen() {
  return (
    <Column>
      <Heading focus={false}>Allow access to this computer</Heading>
      <Body>
        Your browser will ask to let nightscreen.wherekevin.is reach apps on this device. Choose Allow and this page
        connects by itself.
      </Body>
    </Column>
  )
}

export function DeniedScreen() {
  return (
    <Column>
      <p role="status">your browser is blocking the connection</p>
      <Body>
        click the site settings icon left of the address bar, set local network access to allow, reload
      </Body>
    </Column>
  )
}

export function DisconnectedScreen() {
  return (
    <Column>
      <p role="status" className="text-[var(--ns-muted)]">
        can&apos;t reach your nightscreen, waiting for it to come back
      </p>
    </Column>
  )
}

/** True for a few seconds after a check the visitor asked for failed. */
function useJustFailed({ checking, retryFailed }: Connection): boolean {
  const [hidden, setHidden] = useState(false)
  const failed = retryFailed && !checking
  useEffect(() => {
    if (!failed) return
    const timer = setTimeout(() => setHidden(true), 4000)
    return () => {
      clearTimeout(timer)
      setHidden(false)
    }
  }, [failed])
  return failed && !hidden
}

export function OfflineScreen({ state, connection }: Props) {
  const justFailed = useJustFailed(state)
  return (
    <Column compact>
      <Heading focus={state.byUser}>Nightscreen isn&apos;t running</Heading>
      <Body>Start Nightscreen on this computer. If you haven&apos;t installed it, run the command for your system.</Body>
      <InstallCommands />
      <p className="text-sm text-[var(--ns-muted)]" role="status">
        {justFailed
          ? "Still can't find Nightscreen. This page keeps checking."
          : "This page checks again automatically."}
      </p>
      <Actions>
        <Button className={mainButtonClass} disabled={state.checking} onClick={() => void connection.retry()}>
          {state.checking ? "Checking…" : "Retry"}
        </Button>
        <button type="button" className={`${linkClass} text-left`} onClick={connection.showBrowserHelp}>
          Nightscreen is running, but this page can&apos;t connect
        </button>
      </Actions>
    </Column>
  )
}

export function BlockedScreen({ state, connection }: Props) {
  const confirmed = state.view === "blocked"
  const direct = `${state.found?.base ?? `http://localhost:${DEFAULT_PORT}`}/local`
  return (
    <Column>
      <Heading focus={state.byUser}>
        {confirmed ? "Your browser is blocking Nightscreen" : "Can't connect from this page"}
      </Heading>
      <Body>
        {confirmed
          ? `Allow ${HOSTED_HOST} to access apps and devices on this computer in your browser's site settings. Then try again.`
          : "If Nightscreen is running, your browser may be blocking this page from reaching it. Allow access to local apps and devices in the site settings, or update your browser."}
      </Body>
      <Actions>
        <Button className={mainButtonClass} disabled={state.checking} onClick={() => void connection.retry()}>
          {state.checking ? "Checking…" : "Retry"}
        </Button>
        <a className={linkClass} href={direct}>
          Open {direct.replace("http://", "")} directly
        </a>
        {confirmed ? null : (
          <button type="button" className={linkClass} onClick={connection.showInstall}>
            Back to install steps
          </button>
        )}
      </Actions>
      {state.retryFailed ? (
        <p className="text-sm" role="status">
          Still can&apos;t connect.
        </p>
      ) : null}
      <Disclosure label="Browser settings">
        <BrowserHelp />
      </Disclosure>
    </Column>
  )
}

function BrowserHelp() {
  return (
    <ul className="space-y-2 text-sm text-[var(--ns-muted)]">
      <li>
        <b className="font-medium text-[var(--ns-ink)]">Chrome and Edge:</b> Open the site settings next to the address
        bar. Allow local network or loopback access, then return here.
      </li>
      <li>
        <b className="font-medium text-[var(--ns-ink)]">Firefox:</b> Open the permissions for this site from the address
        bar and allow access to local devices.
      </li>
      <li>
        <b className="font-medium text-[var(--ns-ink)]">Safari:</b> Update Safari and try again. If it still can&apos;t
        connect, open Nightscreen directly on this computer.
      </li>
    </ul>
  )
}

type UpdateJob = { state: "idle" | "running" | "error" | "done"; log: string }

export function UpdateScreen({ state, connection }: Props) {
  const { found } = state
  const [job, setJob] = useState<UpdateJob>({ state: "idle", log: "" })
  const working = job.state === "running"

  useEffect(() => {
    if (!working) return
    const timer = setInterval(async () => {
      const res = await connection.update("GET")
      const status = (res?.ok ? await res.json().catch(() => null) : null) as UpdateStatus | null
      if (!status) return
      const state = { error: "error", idle: "done", running: "running", restarting: "running" } as const
      setJob({ state: state[status.state], log: status.log })
    }, 2000)
    return () => clearInterval(timer)
  }, [working, connection])

  if (!found) return null
  const os: SetupOs = found.os
  const desktop = found.version?.install === "desktop"
  // Older installs have no pairing, so there is nothing to ask them with.
  const canUpdate = !desktop && found.version !== null && readToken(found.base) !== null

  async function start() {
    setJob({ state: "running", log: "" })
    const res = await connection.update("POST")
    if (res?.ok || res === null) return
    const error = readApiError(await res.json().catch(() => null))
    setJob({ state: "error", log: error?.message ?? "" })
  }

  return (
    <Column>
      <Heading focus={state.byUser}>Update Nightscreen</Heading>
      <Body>
        This version of Nightscreen doesn&apos;t work with this site anymore. Update it on this computer. Your shelf and
        settings will stay as they are.
      </Body>
      <p className="text-xs text-[var(--ns-muted)]">
        {found.version
          ? `Installed: ${found.version.version} (API ${found.version.apiVersion})`
          : "Installed: older version"}{" "}
        · Required: API {CLIENT_API_VERSION}
      </p>
      {canUpdate ? (
        <>
          <Button className={mainButtonClass} disabled={working} onClick={() => void start()}>
            {working ? "Updating Nightscreen…" : "Update Nightscreen"}
          </Button>
          {job.state === "error" ? (
            <p role="alert">The update didn&apos;t finish. Run the command below, or check the update log.</p>
          ) : null}
          {job.state === "done" ? <p role="status">The update finished, but this version is still too old.</p> : null}
          {job.log ? (
            <Disclosure label="Action log">
              <pre className="max-h-48 overflow-auto text-xs whitespace-pre-wrap">{job.log}</pre>
            </Disclosure>
          ) : null}
        </>
      ) : null}
      {desktop ? (
        <Body>
          Update Nightscreen from{" "}
          <a
            className="text-[var(--ns-link)] underline underline-offset-4"
            href="https://github.com/idkwherekevinis/nightscreen/releases"
          >
            GitHub Releases
          </a>
          , then reopen it.
        </Body>
      ) : (
        <UpdateCommands os={os} installDir={state.initial?.installDir ?? null} />
      )}
      <p className="text-sm text-[var(--ns-muted)]" role="status">
        {state.retryFailed
          ? "Still waiting for the updated version."
          : "This page will continue when the updated version is running."}
      </p>
      <Actions>
        {canUpdate ? (
          <button
            type="button"
            className={keyClass}
            disabled={state.checking}
            onClick={() => void connection.retry()}
          >
            {state.checking ? "Checking…" : "Retry"}
          </button>
        ) : (
          <Button className={mainButtonClass} disabled={state.checking} onClick={() => void connection.retry()}>
            {state.checking ? "Checking…" : "Retry"}
          </Button>
        )}
      </Actions>
    </Column>
  )
}

/** True when this tab already reloaded once and still has the old page. */
export function reloadedInVain(): boolean {
  try {
    return sessionStorage.getItem(RELOADED_KEY) !== null
  } catch {
    return false
  }
}

export function forgetReload() {
  try {
    sessionStorage.removeItem(RELOADED_KEY)
  } catch {
    // Nothing was stored.
  }
}

export function reloadSite() {
  try {
    sessionStorage.setItem(RELOADED_KEY, "1")
  } catch {
    // The page then can't tell it reloaded already, which only changes a hint.
  }
  location.reload()
}

export function ReloadScreen({ state }: { state: Connection }) {
  return (
    <Column>
      <Heading focus={state.byUser}>Reload this page</Heading>
      <Body>
        {reloadedInVain()
          ? "The new page hasn't loaded yet. Try again in a minute."
          : "This page is out of date. Reload it to use Nightscreen."}
      </Body>
      <Actions>
        <Button className={mainButtonClass} onClick={reloadSite}>
          Reload
        </Button>
      </Actions>
    </Column>
  )
}
