"use client"

import { useEffect, useRef, useState } from "react"
import {
  ArrowDown,
  ArrowUp,
  FolderPlus,
  LoaderCircle,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { usePaused, useSession } from "@/components/session"
import { ToggleRow } from "@/components/toggle-row"
import { apiErrorMessage, apiFetch } from "@/lib/api"
import { useDraft } from "@/hooks/use-draft"
import type { FolderSummary } from "@/lib/local-library"
import type { FolderSource, SourceRow, StreamSource } from "@/lib/types"

type SourcesPayload = {
  sources: SourceRow[]
  usingDefaults: boolean
  fromEnv: string[]
  /** What each enabled folder holds (missing from an older server). */
  folders?: FolderSummary[]
  error?: string
}

async function call(method: string, body?: unknown): Promise<SourcesPayload> {
  const res = await apiFetch("/api/sources", {
    method,
    cache: "no-store",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = (await res.json().catch(() => ({}))) as Partial<SourcesPayload>
  if (!res.ok) throw new Error(apiErrorMessage(data, `Request failed (${res.status})`))
  return data as SourcesPayload
}

function isFolder(source: SourceRow): source is FolderSource {
  return source.kind === "folder"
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

const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`

/** "Folder · /media/anime · 340 videos, 312 matched to your shelf" */
export function describeFolder(
  source: FolderSource,
  summary: FolderSummary | undefined,
): { title: string; detail: string; shows: string } {
  const title = source.name || source.path.split(/[\\/]/).filter(Boolean).pop() || source.path
  let counts: string
  if (!source.enabled) counts = "off"
  else if (!summary || summary.scanning) counts = "scanning…"
  else if (summary.error) counts = "can't be read right now"
  else {
    counts = `${plural(summary.videos, "video")}${summary.truncated ? "+" : ""}, ${summary.matched.toLocaleString()} matched to your shelf`
  }
  const list = summary?.shows ?? []
  const shows = list
    .slice(0, 4)
    .map((s) => `${s.name} ${s.files}`)
    .join(" · ")
  return {
    title,
    detail: `Folder · ${source.path} · ${counts}`,
    shows: shows ? `${shows}${list.length > 4 ? " · …" : ""}` : "",
  }
}

export function StreamSources() {
  const [data, setData] = useState<SourcesPayload | null>(null)
  const [draft, setDraft] = useState("")
  const [folderDraft, setFolderDraft] = useDraft("folder", "")
  const [sending, setBusy] = useState(false)
  const busy = usePaused() || sending
  const epoch = useSession()?.epoch
  const [error, setError] = useState<string | null>(null)
  const [localOnly, setLocalOnly] = useState<boolean | null>(null)
  const polls = useRef(0)

  useEffect(() => {
    let alive = true
    call("GET")
      .then((next) => {
        if (!alive) return
        setData(next)
        setError(null)
      })
      .catch((err: Error) => alive && setError(err.message))
    apiFetch("/api/policy", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { policy?: { localOnly?: boolean } } | null) => {
        if (alive && body?.policy) setLocalOnly(!!body.policy.localOnly)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [epoch])

  // A first scan of a big folder can take a moment: look again a few times.
  const scanning = data?.folders?.some((f) => f.scanning) ?? false
  useEffect(() => {
    if (!scanning || busy || polls.current >= 10) return
    const timer = setTimeout(() => {
      polls.current += 1
      call("GET").then(setData).catch(() => undefined)
    }, 2500)
    return () => clearTimeout(timer)
  }, [scanning, busy, data])

  async function run(task: () => Promise<SourcesPayload>) {
    setBusy(true)
    setError(null)
    try {
      setData(await task())
      polls.current = 0
      return true
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      return false
    } finally {
      setBusy(false)
    }
  }

  const sources = data?.sources ?? []
  const folders = sources.filter(isFolder)
  const addons = sources.filter((s): s is StreamSource => !isFolder(s))

  function save(nextFolders: FolderSource[], nextAddons: StreamSource[]) {
    if (!data) return
    const next: SourceRow[] = [...nextFolders, ...nextAddons]
    setData({ ...data, sources: next, usingDefaults: false })
    void run(() => call("PUT", { sources: next }))
  }

  function moved<T>(list: T[], index: number, delta: number): T[] {
    const target = index + delta
    if (target < 0 || target >= list.length) return list
    const next = [...list]
    ;[next[index], next[target]] = [next[target]!, next[index]!]
    return next
  }

  async function saveLocalOnly(value: boolean) {
    const before = localOnly
    setLocalOnly(value)
    try {
      const res = await apiFetch("/api/policy", {
        method: "PUT",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ localOnly: value }),
      })
      if (!res.ok) throw new Error(`Couldn't save that setting (${res.status})`)
    } catch (err) {
      setLocalOnly(before)
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const summaryFor = (path: string) => data?.folders?.find((f) => f.path === path)
  const enabledCount = sources.filter((s) => s.enabled).length + (data?.fromEnv.length ?? 0)

  return (
    <div className="ns-panel space-y-5 p-5 md:p-6">
      <div>
        <h3 className="ns-title">Stream sources</h3>
        <p className="text-sm text-[var(--ns-muted)]">
          Your own folders are checked first: a file there plays at once, with no
          addon and no Stremio. Addons are asked only when no file matches.
        </p>
      </div>

      {!data && !error ? (
        <p className="flex items-center gap-2 text-sm text-[var(--ns-muted)]" role="status">
          <LoaderCircle className="size-4" /> Loading sources…
        </p>
      ) : null}

      {data ? (
        <section className="space-y-2" aria-labelledby="folders-heading">
          <p id="folders-heading" className="ns-kicker text-[var(--ns-muted)]">
            Your folders · checked first
          </p>
          {folders.length === 0 ? (
            <p className="text-xs text-[var(--ns-muted)]">
              No folders yet. Files named like{" "}
              <code className="font-mono text-[var(--ns-ink)]">Show Name - 04.mkv</code> or{" "}
              <code className="font-mono text-[var(--ns-ink)]">Show Name S01E04.mkv</code>, in a
              folder named after the show, are matched to your shelf.
            </p>
          ) : (
            <ul className="space-y-2">
              {folders.map((source, index) => {
                const { title, detail, shows } = describeFolder(source, summaryFor(source.path))
                return (
                  <li
                    key={source.id ?? source.path}
                    className="min-w-0 border-2 border-[var(--ns-line)] px-3 py-2"
                  >
                    <ToggleRow
                      id={`folder-${index}`}
                      label={title}
                      checked={source.enabled}
                      onChange={(enabled) =>
                        save(
                          folders.map((s, i) => (i === index ? { ...s, enabled } : s)),
                          addons,
                        )
                      }
                    />
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="break-all font-mono text-xs text-[var(--ns-muted)]" title={source.path}>
                          {detail}
                        </p>
                        {shows ? (
                          <p className="truncate text-xs text-[var(--ns-muted)]" title={shows}>
                            {shows}
                          </p>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 items-center">
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={`Move ${title} up`}
                          disabled={busy || index === 0}
                          onClick={() => save(moved(folders, index, -1), addons)}
                        >
                          <ArrowUp />
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={`Move ${title} down`}
                          disabled={busy || index === folders.length - 1}
                          onClick={() => save(moved(folders, index, 1), addons)}
                        >
                          <ArrowDown />
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={`Remove ${title}`}
                          disabled={busy}
                          onClick={() => save(folders.filter((_, i) => i !== index), addons)}
                        >
                          <Trash2 />
                        </Button>
                      </div>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}

          <form
            className="flex min-w-0 gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              const path = folderDraft.trim()
              if (!path) return
              void run(() => call("POST", { kind: "folder", path })).then(
                (ok) => ok && setFolderDraft(""),
              )
            }}
          >
            <Input
              aria-label="Folder path"
              placeholder="/home/you/Anime or D:\Anime"
              className="font-mono"
              value={folderDraft}
              onChange={(e) => setFolderDraft(e.target.value)}
              disabled={sending}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
            />
            <Button type="submit" disabled={busy || !folderDraft.trim()}>
              {sending ? <LoaderCircle /> : <FolderPlus />}
              Add a folder
            </Button>
          </form>

          {folders.length > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => void run(() => call("POST", { rescan: true }))}
              >
                <RefreshCw className={sending ? "opacity-60" : undefined} />
                Rescan
              </Button>
              {localOnly !== null ? (
                <div className="min-w-0 flex-1 basis-60">
                  <ToggleRow
                    id="local-only"
                    label="Only pick episodes I have as files"
                    checked={localOnly}
                    onChange={(value) => void saveLocalOnly(value)}
                  />
                </div>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}

      {data ? (
        <section className="space-y-2" aria-labelledby="addons-heading">
          <p id="addons-heading" className="ns-kicker text-[var(--ns-muted)]">
            Stremio addons · in this order
          </p>
          {data.fromEnv.length > 0 ? (
            <p className="break-words text-xs text-[var(--ns-muted)] [overflow-wrap:anywhere]">
              {data.fromEnv.length} more from{" "}
              <code className="break-all font-mono text-[var(--ns-ink)]">NIGHTSCREEN_STREAM_ADDONS</code>,
              always asked first among addons.
            </p>
          ) : null}
          <ul className="space-y-2">
            {addons.map((source, index) => {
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
                      save(
                        folders,
                        addons.map((s, i) => (i === index ? { ...s, enabled } : s)),
                      )
                    }
                  />
                  <div className="flex items-center justify-between gap-2">
                    <p className="truncate text-xs text-[var(--ns-muted)]" title={source.url}>
                      {detail}
                    </p>
                    <div className="flex shrink-0 items-center">
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`Move ${title} up`}
                        disabled={busy || index === 0}
                        onClick={() => save(folders, moved(addons, index, -1))}
                      >
                        <ArrowUp />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`Move ${title} down`}
                        disabled={busy || index === addons.length - 1}
                        onClick={() => save(folders, moved(addons, index, 1))}
                      >
                        <ArrowDown />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`Remove ${title}`}
                        disabled={busy}
                        onClick={() => save(folders, addons.filter((_, i) => i !== index))}
                      >
                        <Trash2 />
                      </Button>
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>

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
              disabled={sending}
            />
            <Button type="submit" disabled={busy || !draft.trim()}>
              {sending ? <LoaderCircle /> : <Plus />}
              Add
            </Button>
          </form>
        </section>
      ) : null}

      {data && enabledCount === 0 ? (
        <p className="text-sm text-[var(--ns-warn)]" role="status">
          No sources are on, so nothing can play until you add or turn one on.
        </p>
      ) : null}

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
          <RotateCcw /> Use the built-in addon list
        </Button>
      ) : null}
    </div>
  )
}
