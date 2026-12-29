"use client"

import { useCallback, useEffect, useId, useRef, useState } from "react"
import { CircleAlert, CircleCheck, CircleX, LoaderCircle, RefreshCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { InstallGuide } from "@/components/install-guide"
import { RichText } from "@/components/rich-text"
import { apiFetch } from "@/lib/api"
import type { HealthCheck, HealthReport } from "@/lib/health"

const ICONS = {
  ok: <CircleCheck className="size-4 shrink-0 text-[var(--ns-link)]" aria-label="ready" />,
  warn: <CircleAlert className="size-4 shrink-0 text-[var(--ns-star)]" aria-label="warning" />,
  fail: <CircleX className="size-4 shrink-0 text-[var(--ns-warn)]" aria-label="problem" />,
} satisfies Record<HealthCheck["status"], React.ReactNode>

export function SystemCheck({
  onReport,
  className = "",
}: {
  /** Told about every finished check, so the stage can flag problems. */
  onReport?: (report: HealthReport) => void
  className?: string
}) {
  const [report, setReport] = useState<HealthReport | null>(null)
  const listId = useId()
  const onReportRef = useRef(onReport)
  useEffect(() => {
    onReportRef.current = onReport
  })
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [open, setOpen] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await apiFetch("/api/health", { cache: "no-store" })
      if (!res.ok) throw new Error(`Couldn't run the setup check (${res.status}).`)
      const next = (await res.json()) as HealthReport
      setReport(next)
      onReportRef.current?.(next)
    } catch (err) {
      setError(
        err instanceof Error && err.message.startsWith("Couldn't")
          ? err.message
          : "Couldn't reach Nightscreen to run the setup check.",
      )
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    const id = setTimeout(() => void load(), 0)
    return () => clearTimeout(id)
  }, [load])

  const problems = report?.checks.filter((c) => c.status !== "ok") ?? []
  const failures = report?.checks.filter((c) => c.status === "fail").length ?? 0
  const shown = open ? report?.checks ?? [] : problems
  const summary = !report
    ? "Checking your setup…"
    : problems.length === 0
      ? "Everything Nightscreen needs is ready."
      : report.ok
        ? `${problems.length} thing${problems.length === 1 ? "" : "s"} to look at.`
        : `${failures} thing${failures === 1 ? "" : "s"} need${failures === 1 ? "s" : ""} fixing before episodes can play.`

  return (
    <div id="setup" className={`ns-panel scroll-mt-6 space-y-3 p-5 md:p-6 ${className}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="ns-title">Setup</h3>
          <p className="text-sm text-[var(--ns-muted)]" role="status">
            {summary}
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Check again"
          disabled={loading}
          onClick={() => void load()}
        >
          {loading ? <LoaderCircle /> : <RefreshCw />}
        </Button>
      </div>

      {shown.length > 0 ? (
        <ul id={listId} className="space-y-2">
          {shown.map((check) => (
            <li key={check.id} className="flex gap-2 text-sm">
              <span className="mt-0.5">{ICONS[check.status]}</span>
              <span className="min-w-0 break-words [overflow-wrap:anywhere]">
                <span className="font-medium text-[var(--ns-ink)]">{check.label}</span>
                <span className="text-[var(--ns-muted)]">
                  {" "}
                  · <RichText text={check.detail} />
                </span>
                {check.fix ? (
                  <span className="mt-0.5 block text-xs text-[var(--ns-ink)]/80">
                    <RichText text={check.fix} />
                  </span>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      <InstallGuide />

      {report ? (
        <button
          type="button"
          className="py-1 text-xs text-[var(--ns-muted)] underline-offset-2 hover:underline"
          aria-expanded={open}
          aria-controls={shown.length > 0 ? listId : undefined}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? "Show only problems" : "Show every check"}
        </button>
      ) : null}

      {error ? (
        <p className="text-sm text-[var(--ns-warn)]" role="status">
          {error}
        </p>
      ) : null}
    </div>
  )
}
