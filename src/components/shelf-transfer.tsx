"use client"

import { useRef, useState } from "react"
import { Download, LoaderCircle, Upload } from "lucide-react"
import { Button, buttonVariants } from "@/components/ui/button"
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
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null)

  async function importFile(file: File) {
    setMessage(null)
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
      const res = await fetch("/api/shelf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shelf, mode: "merge" }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || "Import failed")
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
    } finally {
      setBusy(false)
      if (input.current) input.current.value = ""
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <a href="/api/shelf" download className={buttonVariants({ variant: "outline", size: "sm" })}>
          <Download /> Export shelf
        </a>
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          {busy ? <LoaderCircle className="animate-spin" /> : <Upload />} Import shelf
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
    </div>
  )
}
