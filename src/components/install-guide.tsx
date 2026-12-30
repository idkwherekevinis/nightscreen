"use client"

import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { usePaused, useSession } from "@/components/session"
import { ToggleRow } from "@/components/toggle-row"
import { apiFetch } from "@/lib/api"
import { watchOverflowMore } from "@/lib/overflow-more"
import type { UpdateStatus } from "@/lib/local-api-contract"
import { SetupAuthError, setupClient, type SetupAction } from "@/lib/setup-client"
import {
  SETUP_COMMANDS,
  stopCommand,
  type ActionResponse,
  type SetupOs,
  type SetupStatus,
  type TailscaleInstallResponse,
} from "@/lib/setup-contract"

const platforms = [
  ["macos", "macOS"],
  ["linux", "Linux"],
  ["windows", "Windows"],
] as const
const actions = [
  ["stremio/start", "Start"],
  ["stremio/restart", "Restart"],
  ["stremio/stop", "Stop"],
  ["update", "Update Nightscreen"],
] as const
const tokenKey = "nightscreen.setup-token"
const keyClass = "ns-key px-3 py-1.5 text-sm"

export function browserOs(): SetupOs {
  if (/win/i.test(navigator.platform)) return "windows"
  return /mac/i.test(navigator.platform) ? "macos" : "linux"
}

export function Command({
  label,
  command,
  shown = command,
  copyName,
  commandName,
}: {
  /** Visible title. Omit when a nearby label already names the row. */
  label?: string
  command: string
  /** What the block shows, when that isn't exactly what Copy copies. */
  shown?: string
  /** The Copy button's own name, for pages with more than one. */
  copyName?: string
  /** Accessible name for the command when the row has no visible title. */
  commandName?: string
}) {
  const [feedback, setFeedback] = useState("")
  const code = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!feedback) return
    const timeout = setTimeout(() => setFeedback(""), 2400)
    return () => clearTimeout(timeout)
  }, [feedback])
  useLayoutEffect(() => {
    const el = code.current
    if (!el) return
    return watchOverflowMore(el)
  }, [shown])

  async function copy() {
    try {
      await navigator.clipboard.writeText(command)
      setFeedback("Copied")
    } catch {
      setFeedback("Select and copy manually")
    }
  }

  const copyButton = (
    <button type="button" className={`${keyClass} shrink-0`} onClick={copy} aria-live="polite" aria-label={feedback || copyName}>
      {feedback || "Copy"}
    </button>
  )
  const commandBlock = (
    <code
      ref={code}
      aria-label={label ? undefined : commandName}
      className="ns-command block min-w-0 max-w-full flex-1 overflow-x-auto whitespace-nowrap select-all text-xs"
    >
      {shown}
    </code>
  )

  return (
    <div className="space-y-1.5 rounded-xl bg-[var(--ns-panel-2)] p-2.5 sm:space-y-2 sm:p-3">
      {label ? (
        <>
          <div className="flex items-center justify-between gap-2">
            <span className="min-w-0 font-medium">{label}</span>
            {copyButton}
          </div>
          {commandBlock}
        </>
      ) : (
        <div className="flex items-center gap-2">
          {commandBlock}
          {copyButton}
        </div>
      )}
    </div>
  )
}

function StatusStrip({ status }: { status: SetupStatus }) {
  const { stremio, autostart, tailscale } = status
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--ns-muted)]">
      {!stremio.running && <span>{"Stremio isn't running"}</span>}
      {autostart.enabled && <span>Starts at login</span>}
      {tailscale.state !== "not_installed" && (
        <span>Tailscale {tailscale.state.replaceAll("_", " ")} {tailscale.hostname}</span>
      )}
      {tailscale.url && /^https?:\/\//.test(tailscale.url) && (
        <a className="text-[var(--ns-link)] underline" href={tailscale.url} target="_blank" rel="noreferrer">
          {tailscale.url}
        </a>
      )}
    </div>
  )
}

type Task = SetupAction | "tailscale" | "autostart"

function InstallDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  // On the hosted site the transport finds Nightscreen and adds its own token.
  const session = useSession()
  const hosted = session !== null
  const paused = usePaused()
  const [client] = useState(() => setupClient(hosted ? "localhost" : location.hostname))
  const [status, setStatus] = useState<SetupStatus | "checking" | "locked" | "offline">("checking")
  const [override, setOverride] = useState<SetupOs>()
  const [autoToken, setAutoToken] = useState<string | null | undefined>(hosted ? "added by the transport" : undefined)
  const [manualToken, setManualToken] = useState(() => {
    try {
      return localStorage.getItem(tokenKey) ?? ""
    } catch {
      return ""
    }
  })
  const [pending, setPending] = useState<Task | null>(null)
  const [result, setResult] = useState<ActionResponse | null>(null)
  const [updated, setUpdated] = useState(false)
  const [lastTask, setLastTask] = useState<Task | null>(null)
  const [step, setStep] = useState<TailscaleInstallResponse | null>(null)
  const [error, setError] = useState("")
  const live = typeof status === "object" ? status : null
  const os = override ?? live?.os ?? browserOs()
  const { oneLiner, fromCheckout } = SETUP_COMMANDS[os]
  const token = autoToken === null ? manualToken.trim() : autoToken
  const disabled = paused || !live || !token || pending !== null

  useEffect(() => {
    dialog.current?.showModal()
    if (hosted) return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)])
    client.token(signal).catch(() => null).then((value) => {
      if (!controller.signal.aborted) setAutoToken(value)
    })
    return () => controller.abort()
  }, [client, hosted])

  useEffect(() => {
    if (pending) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)])
      try {
        const next = await client.status(signal)
        if (controller.signal.aborted) return
        setStatus(next)
        if (next.tailscale.state === "logged_in") setStep(null)
      } catch (err) {
        if (controller.signal.aborted) return
        setStatus(err instanceof SetupAuthError ? "locked" : "offline")
      }
      timer = setTimeout(poll, 5000)
    }
    void poll()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [client, pending])

  // To the hosted site an update answers at once and goes on in the background.
  const updating = hosted && result?.state === "running"
  useEffect(() => {
    if (!updating) return
    const timer = setInterval(async () => {
      try {
        const res = await apiFetch("/api/setup/update")
        if (!res.ok) return
        const { state, log } = (await res.json()) as UpdateStatus
        setResult({ state: state === "error" ? "error" : state === "idle" ? "ok" : "running", log })
      } catch {
        // Expected while it restarts.
      }
    }, 2000)
    return () => clearInterval(timer)
  }, [updating])

  async function run(task: Task) {
    if (!token || !live || pending) return
    setPending(task)
    setResult(null)
    setError("")
    setUpdated(false)
    setLastTask(task)
    try {
      if (task === "autostart") {
        const { autostart } = await client.autostart({ enabled: !live.autostart.enabled }, token)
        setStatus({ ...live, autostart })
      } else if (task === "tailscale") {
        setStep(null)
        setStep(await client.tailscale(token))
      } else if (task === "update" && session?.updateNightscreen) {
        setResult({ state: "running", log: "" })
        const next = await session.updateNightscreen()
        setResult(next)
        setUpdated(next.state === "ok")
      } else {
        setResult(await client.action(task, token))
      }
    } catch (err) {
      if (err instanceof SetupAuthError) setStatus("locked")
      setError(err instanceof Error ? err.message : "Couldn't reach Nightscreen.")
    } finally {
      setPending(null)
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby="install-title"
      onClose={onClose}
      className="ns-panel fixed! inset-0 m-auto! max-h-[90dvh] w-[min(36rem,94vw)] space-y-4 overflow-y-auto overscroll-contain p-4 text-sm text-[var(--ns-ink)] [overflow-wrap:anywhere] backdrop:bg-black/50 sm:p-6"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 id="install-title" className="ns-title">Install guide</h2>
        <button type="button" className={keyClass} onClick={() => dialog.current?.close()}>Close</button>
      </div>
      <div role="status">
        {live ? <StatusStrip status={live} /> : status === "checking" ? "Checking local setup…" :
          status === "locked" ? "Setup is locked while Wi-Fi access is on. Enter your Nightscreen PIN to unlock local setup controls." :
          "Nightscreen is offline. Run a command below on this computer to get started."}
      </div>
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Operating system">
        {platforms.map(([id, label]) => (
          <label key={id} className="relative">
            <input
              type="radio"
              name="install-os"
              className="peer absolute inset-0 size-full cursor-pointer opacity-0"
              checked={os === id}
              onChange={() => setOverride(id)}
            />
            <span className="ns-chip peer-checked:bg-none! peer-checked:bg-[var(--ns-hl)]! peer-checked:text-[var(--ns-on-hl)]! peer-focus-visible:outline-2">
              {label}
            </span>
          </label>
        ))}
      </div>
      <div key={os} className="space-y-2">
        <Command
          label={os === "windows" ? "Run in PowerShell" : os === "linux"
            ? "Run in Terminal (Linux)"
            : "Run in Terminal (macOS)"}
          command={oneLiner}
        />
        <details>
          <summary className="cursor-pointer py-1 text-xs text-[var(--ns-muted)]">From a checkout</summary>
          <Command label="Run in the project folder" command={fromCheckout} />
          <p className="text-xs text-[var(--ns-muted)]">
            Then open <code className="font-mono">nightscreen.wherekevin.is</code>.
          </p>
        </details>
      </div>
      {autoToken === null && (
        <label className="block space-y-1">
          <span>Pairing token from setup or data/.setup-token</span>
          <input
            type="password"
            autoComplete="off"
            className="w-full rounded-lg border border-[var(--ns-line)] px-3 py-2"
            value={manualToken}
            onChange={(e) => {
              const value = e.target.value
              setManualToken(value)
              try {
                if (value) localStorage.setItem(tokenKey, value)
                else localStorage.removeItem(tokenKey)
              } catch {
                // Private browsing may block storage. The token still works in this dialog.
              }
            }}
          />
        </label>
      )}
      <div>
        <ToggleRow
          id="setup-autostart"
          label={pending === "autostart" ? "Saving…" : "Start at login"}
          checked={live?.autostart.enabled ?? false}
          disabled={disabled || !live?.autostart.supported}
          onChange={() => void run("autostart")}
        />
        {live && !live.autostart.supported && <p>Starting at login isn’t supported on this computer.</p>}
      </div>
      <div className="space-y-2">
        <StopNightscreen os={live?.os ?? browserOs()} />
        <p className="text-xs text-[var(--ns-muted)]">It starts again at login unless Start at login is off.</p>
      </div>
      <div className="space-y-2">
        <button type="button" className={keyClass} disabled={disabled || live?.tailscale.loggedIn} onClick={() => void run("tailscale")}>
          {pending === "tailscale" ? "Setting up Tailscale…" : "Set up Tailscale (optional)"}
        </button>
        {step && (
          <div role="status" className={step.state === "error" ? "text-[var(--ns-warn)]" : ""}>
            <p>{step.nextStep}</p>
            {step.state === "needs_privilege" && <p>{live?.os === "windows" ? "Approve the administrator prompt (UAC)." : "Use sudo if prompted for administrator access."}</p>}
            {step.state === "needs_login" && step.authUrl?.startsWith("https://") && (
              <a href={step.authUrl} target="_blank" rel="noreferrer" className="text-[var(--ns-link)] underline">Sign in to Tailscale</a>
            )}
          </div>
        )}
      </div>
      <div className="space-y-2">
        <h3 className="ns-kicker">Stremio &amp; Nightscreen</h3>
        <div className="flex flex-wrap gap-2">
          {actions.map(([task, label]) => (
            <button key={task} type="button" className={keyClass} disabled={disabled} onClick={() => void run(task)}>
              {label}{pending === task && "…"}
            </button>
          ))}
        </div>
        {error && <p role="alert" className="text-[var(--ns-warn)]">{error}</p>}
        {pending === "update" ? (
          <p role="status">Updating Nightscreen… This can take a few minutes. Leave this page open.</p>
        ) : null}
        {updated ? <p role="status">The update finished. Nightscreen is running again.</p> : null}
        {lastTask === "update" && result?.state === "error" && pending !== "update" ? (
          <p role="alert">The update didn&apos;t finish. Check the update log.</p>
        ) : null}
        {result && (
          <details className={result.state === "error" ? "text-[var(--ns-warn)]" : ""}>
            <summary className="cursor-pointer">Action log · {result.state}</summary>
            <pre className="mt-2 max-h-48 overflow-auto text-xs whitespace-pre-wrap">{result.log}</pre>
          </details>
        )}
      </div>
    </dialog>
  )
}

/** The install guide's stop row: the command for this computer, with Copy. */
export function StopNightscreen({ os, titled = true }: { os?: SetupOs; titled?: boolean } = {}) {
  return (
    <Command
      label={titled ? "Stop Nightscreen" : undefined}
      command={stopCommand(os ?? browserOs())}
      copyName="Copy stop command"
      commandName="Stop Nightscreen"
    />
  )
}

/** Hosted dashboard after pairing: the same stop row, under a muted label. */
export function HostedStopNightscreen() {
  return (
    <div className="space-y-2">
      <p className="ns-kicker">stop nightscreen</p>
      <StopNightscreen titled={false} />
    </div>
  )
}

export function InstallGuide() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className={keyClass} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        Install guide
      </button>
      {open && <InstallDialog onClose={() => setOpen(false)} />}
    </>
  )
}
