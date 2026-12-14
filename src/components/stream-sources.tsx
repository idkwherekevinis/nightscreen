"use client"

import { useEffect, useState } from "react"
import { ArrowDown, ArrowUp, LoaderCircle, Plus, RotateCcw, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ToggleRow } from "@/components/toggle-row"
import type { StreamSource } from "@/lib/types"

type SourcesPayload = {
  sources: StreamSource[]
  usingDefaults: boolean
  fromEnv: string[]
  error?: string
}

async function call(method: string, body?: unknown): Promise<SourcesPayload> {
  const res = await fetch("/api/sources", {
    method,
    cache: "no-store",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = (await res.json().catch(() => ({}))) as Partial<SourcesPayload>
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`)
  return data as SourcesPayload
}

export function describeSource(source: StreamSource): { title: string; detail: string } {
  let host = source.url
  let rest = ""
  try {
    const url = new URL(source.url)
    host = url.hostname
    rest = decodeURIComponent(url.pathname).replace(/^\/+/, "")
  } catch {
    // Stored URLs are validated, so this only guards odd hand edits.
  }
  const providers = rest.match(/providers=([^/|]+)/)?.[1]
  const detail = providers
    ? `${providers.split(",").length} providers`
    : rest
      ? "custom config"
      : host
  return { title: source.name || host, detail }
}

export function StreamSources() {
  const [data, setData] = useState<SourcesPayload | null>(null)
  const [draft, setDraft] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    call("GET")
      .then((next) => alive && setData(next))
      .catch((err: Error) => alive && setError(err.message))
    return () => {
      alive = false
    }
  }, [])

  async function run(task: () => Promise<SourcesPayload>) {
    setBusy(true)
    setError(null)
    try {
      setData(await task())
      return true
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      return false
    } finally {
      setBusy(false)
    }
  }

  function save(sources: StreamSource[]) {
    if (!data) return
    setData({ ...data, sources, usingDefaults: false })
    void run(() => call("PUT", { sources }))
  }

  function move(index: number, delta: number) {
    if (!data) return
    const next = [...data.sources]
    const target = index + delta
    if (target < 0 || target >= next.length) return
    ;[next[index], next[target]] = [next[target], next[index]]
    save(next)
  }

  const sources = data?.sources ?? []
  const enabledCount = sources.filter((s) => s.enabled).length + (data?.fromEnv.length ?? 0)

  return (
    <div className="ns-panel space-y-4 p-5 md:p-6">
      <div>
        <h3 className="font-display text-3xl uppercase leading-none text-[var(--ns-ink)]">Stream sources</h3>
        <p className="text-sm text-[var(--ns-muted)]">
          Stremio addons asked for streams, in this order. Paste an addon&apos;s
          install or manifest link to add one.
        </p>
      </div>

      {!data && !error ? (
        <p className="flex items-center gap-2 text-sm text-[var(--ns-muted)]" role="status">
          <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" /> Loading sources…
        </p>
      ) : null}

      {data && data.fromEnv.length > 0 ? (
        <p className="break-words text-xs text-[var(--ns-muted)] [overflow-wrap:anywhere]">
          {data.fromEnv.length} more from{" "}
          <code className="break-all font-mono text-[var(--ns-ink)]">NIGHTSCREEN_STREAM_ADDONS</code>,
          always asked first.
        </p>
      ) : null}

      {data ? (
        <ul className="space-y-2">
          {sources.map((source, index) => {
            const { title, detail } = describeSource(source)
            return (
              <li
                key={source.id ?? source.url}
                className="min-w-0 border-2 border-[var(--ns-line)] px-3 py-2"
              >
                <ToggleRow
                  id={`source-${index}`}
                  label={title}
                  checked={source.enabled}
                  onChange={(enabled) =>
                    save(sources.map((s, i) => (i === index ? { ...s, enabled } : s)))
                  }
                />
                <div className="flex items-center justify-between gap-2">
                  <p
                    className="truncate text-xs text-[var(--ns-muted)]"
                    title={source.url}
                  >
                    {detail}
                  </p>
                  <div className="flex shrink-0 items-center">
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`Move ${title} up`}
                      disabled={busy || index === 0}
                      onClick={() => move(index, -1)}
                    >
                      <ArrowUp />
                    </Button>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`Move ${title} down`}
                      disabled={busy || index === sources.length - 1}
                      onClick={() => move(index, 1)}
                    >
                      <ArrowDown />
                    </Button>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`Remove ${title}`}
                      disabled={busy}
                      onClick={() => save(sources.filter((_, i) => i !== index))}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                </div>
              </li>
            )
          })}
        </ul>
      ) : null}

      {data && enabledCount === 0 ? (
        <p className="text-sm text-[var(--ns-warn)]" role="status">
          No sources are on, so nothing can play until you add or turn one on.
        </p>
      ) : null}

      <form
        className="flex min-w-0 gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          const url = draft.trim()
          if (!url) return
          void run(() => call("POST", { url })).then((ok) => ok && setDraft(""))
        }}
      >
        <Input
          aria-label="Addon link"
          placeholder="https://…/manifest.json"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          disabled={busy || !data}
        />
        <Button type="submit" disabled={busy || !data || !draft.trim()}>
          {busy ? <LoaderCircle className="animate-spin" /> : <Plus />}
          Add
        </Button>
      </form>

      {error ? (
        <p className="break-words text-sm text-[var(--ns-warn)] [overflow-wrap:anywhere]" role="status">
          {error}
        </p>
      ) : null}

      {data && !data.usingDefaults ? (
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => void run(() => call("DELETE"))}
        >
          <RotateCcw /> Use the built-in list
        </Button>
      ) : null}
    </div>
  )
}
