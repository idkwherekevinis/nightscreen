"use client"

import { useSession } from "@/components/session"
import { statusHasLineup } from "@/lib/lineup-ready"

type Phase = "idle" | "working" | "ok" | "error"

/** Hosted dashboard: true when this local copy can serve the lineup tab. */
export function useLineupReady(status: { policy?: object }): boolean {
  const session = useSession()
  return session === null || statusHasLineup(status)
}

export function LineupUpdateNotice({
  phase,
  log,
  onUpdate,
}: {
  phase: Phase
  log: string
  onUpdate: () => void
}) {
  const session = useSession()

  return (
    <div
      role="status"
      className="mt-4 space-y-3 rounded-xl border border-[var(--ns-line)] bg-[var(--ns-panel)] px-4 py-3 text-sm text-[var(--ns-ink)]"
    >
      {phase === "ok" ? null : (
        <>
          <p className="font-medium">Update Nightscreen to use lineup</p>
          <p className="text-[var(--ns-muted)]">
            This copy of Nightscreen is too old for the lineup. Update it on this computer. Your shelf and settings stay
            as they are.
          </p>
        </>
      )}
      {phase !== "ok" && session?.updateNightscreen ? (
        <button
          type="button"
          className="ns-key px-3 py-1.5 text-sm max-sm:min-h-11"
          disabled={phase === "working"}
          onClick={onUpdate}
        >
          {phase === "working" ? "Updating Nightscreen…" : "Update Nightscreen"}
        </button>
      ) : null}
      {phase !== "ok" && !session?.updateNightscreen ? (
        <p className="text-[var(--ns-muted)]">Open Settings, then Install guide, and choose Update Nightscreen.</p>
      ) : null}
      {phase === "working" ? (
        <p className="text-sm text-[var(--ns-muted)]">This can take a few minutes. Leave this page open.</p>
      ) : null}
      {phase === "ok" ? <p>The update finished. Nightscreen is running again.</p> : null}
      {phase === "error" ? (
        <p role="alert">The update didn&apos;t finish. Open Settings, then Install guide, or check the update log.</p>
      ) : null}
      {log ? (
        <details>
          <summary className="cursor-pointer">Action log</summary>
          <pre className="mt-2 max-h-48 overflow-auto text-xs whitespace-pre-wrap">{log}</pre>
        </details>
      ) : null}
    </div>
  )
}
