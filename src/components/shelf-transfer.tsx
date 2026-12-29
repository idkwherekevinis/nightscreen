"use client"

import { useRef, useState } from "react"
import { Download, LoaderCircle, Upload } from "lucide-react"
import { Button, buttonVariants } from "@/components/ui/button"
import { usePaused, useSession } from "@/components/session"
import { apiErrorMessage, apiFetch } from "@/lib/api"
import type { AllowlistedShow, Channel } from "@/lib/types"

const MAX_FILE_BYTES = 2 * 1024 * 1024

/** Export the shelf to a file, or add shows from someone else's. */
export function ShelfTransfer({
  onShows,
}: {
  /** The shelf and channels after an import. */
  onShows: (shows: AllowlistedShow[], channels?: Channel[]) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const hosted = useSession() !== null
  const paused = usePaused()
  const [busy, setBusy] = useState(false)
  // Hosted only: a file whose import didn't go through, to try again.
  const [unsent, setUnsent] = useState<File | null>(null)
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null)

  async function importFile(file: File) {
    setMessage(null)
    setUnsent(null)
    if (file.size > MAX_FILE_BYTES) {
      setMessage({ text: "That file is too big to be a shelf", error: true })
      return
    }
    setBusy(true)
    try {
      let shelf: unknown
      try {
        shelf = JSON.parse(await file.text())
      } catch {
        throw new Error("That file isn't valid JSON")
      }
      const res = await apiFetch("/api/shelf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shelf, mode: "merge" }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(apiErrorMessage(data, "Import failed"))
      onShows(data.shows, data.channels)
      const skipped = data.skipped ? `, skipped ${data.skipped} that couldn't be read` : ""
      const channels = data.channelsAdded
        ? ` Added ${data.channelsAdded} channel${data.channelsAdded === 1 ? "" : "s"}.`
        : ""
      setMessage({
        text:
          (data.added === 0
            ? `Everything in that file is already on your shelf${skipped}.`
            : `Added ${data.added} show${data.added === 1 ? "" : "s"}${skipped}.`) + channels,
        error: false,
      })
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : "Import failed", error: true })
      if (hosted) setUnsent(file)
    } finally {
      setBusy(false)
      if (input.current) input.current.value = ""
    }
  }

  /** A link can't carry the pairing token, so the hosted site saves the file itself. */
  async function exportFile() {
    setMessage(null)
    try {
      const res = await apiFetch("/api/shelf")
      if (!res.ok) throw new Error(apiErrorMessage(await res.json().catch(() => null), "Export failed"))
      const link = document.createElement("a")
      link.href = URL.createObjectURL(await res.blob())
      link.download =
        res.headers.get("Content-Disposition")?.match(/filename="?([^";]+)/)?.[1] ?? "nightscreen-shelf.json"
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 1000)
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : "Export failed", error: true })
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {hosted ? (
          <Button variant="outline" size="sm" disabled={paused} onClick={() => void exportFile()}>
            <Download /> Export shelf
          </Button>
        ) : (
          <a href="/api/shelf" download className={buttonVariants({ variant: "outline", size: "sm" })}>
            <Download /> Export shelf
          </a>
        )}
        <Button
          variant="outline"
          size="sm"
          disabled={busy || paused}
          onClick={() => input.current?.click()}
        >
          {busy ? <LoaderCircle /> : <Upload />} Import shelf
        </Button>
        <input
          ref={input}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0]
            if (file) void importFile(file)
          }}
        />
      </div>
      {message ? (
        <p
          className={`text-xs ${message.error ? "text-[var(--ns-warn)]" : "text-[var(--ns-muted)]"}`}
          role="status"
        >
          {message.text}
        </p>
      ) : null}
      {unsent ? (
        <Button variant="ghost" size="sm" disabled={busy || paused} onClick={() => void importFile(unsent)}>
          Import {unsent.name} again
        </Button>
      ) : null}
    </div>
  )
}
