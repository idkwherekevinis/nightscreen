"use client"

import { useCallback, useEffect, useState } from "react"
import { CircleAlert, CircleCheck, CircleX, LoaderCircle, RefreshCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import type { HealthCheck, HealthReport } from "@/lib/health"

const ICONS = {
  ok: <CircleCheck className="size-4 shrink-0 text-[var(--ns-hot)]" aria-label="ready" />,
  warn: <CircleAlert className="size-4 shrink-0 text-[var(--ns-amber)]" aria-label="warning" />,
  fail: <CircleX className="size-4 shrink-0 text-[var(--ns-warn)]" aria-label="problem" />,
} satisfies Record<HealthCheck["status"], React.ReactNode>

export function SystemCheck() {
  const [report, setReport] = useState<HealthReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [open, setOpen] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch("/api/health", { cache: "no-store" })
      if (!res.ok) throw new Error(`Check failed (${res.status})`)
      setReport((await res.json()) as HealthReport)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    const id = setTimeout(() => void load(), 0)
    return () => clearTimeout(id)
  }, [load])

  const problems = report?.checks.filter((c) => c.status !== "ok") ?? []
  const shown = open ? report?.checks ?? [] : problems
  const summary = !report
    ? "Checking your setup…"
    : problems.length === 0
      ? "Everything Nightscreen needs is ready."
      : report.ok
        ? `${problems.length} thing${problems.length === 1 ? "" : "s"} to look at.`
        : "Something needs fixing before episodes can play."

  return (
    <div className="ns-panel space-y-3 p-5 md:p-6">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="font-display text-3xl uppercase leading-none text-[var(--ns-ink)]">Setup</h3>
          <p className="text-sm text-[var(--ns-muted)]">{summary}</p>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Check again"
          disabled={loading}
          onClick={() => void load()}
        >
          {loading ? <LoaderCircle className="animate-spin" /> : <RefreshCw />}
        </Button>
      </div>

      {shown.length > 0 ? (
        <ul className="space-y-2">
          {shown.map((check) => (
            <li key={check.id} className="flex gap-2 text-sm">
              <span className="mt-0.5">{ICONS[check.status]}</span>
              <span>
                <span className="font-medium text-[var(--ns-ink)]">{check.label}</span>
                <span className="text-[var(--ns-muted)]"> · {check.detail}</span>
                {check.fix ? (
                  <span className="block text-xs text-[var(--ns-ink)]/80">{check.fix}</span>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      {report ? (
        <button
          type="button"
          className="text-xs text-[var(--ns-muted)] underline-offset-2 hover:underline"
          onClick={() => setOpen((v) => !v)}
        >
          {open ? "Show only problems" : "Show every check"}
        </button>
      ) : null}

      {error ? <p className="text-sm text-[var(--ns-warn)]">{error}</p> : null}
    </div>
  )
}
