"use client"

import { useEffect, useId, useState } from "react"
import { LoaderCircle } from "lucide-react"
import { Label } from "@/components/ui/label"
import { usePaused } from "@/components/session"
import { apiFetch } from "@/lib/api"
import type { InvalidTmdbKey, LineupPolicyResponse } from "@/lib/lineup-contract"

type Mode = "empty" | "saved" | "replace"

function readKeySet(data: unknown): boolean {
  if (!data || typeof data !== "object") return false
  const row = data as { tmdbKeySet?: unknown; policy?: { tmdbKeySet?: unknown } }
  return row.tmdbKeySet === true || row.policy?.tmdbKeySet === true
}

/** Optional TMDB key for upcoming dates. Never shows a saved key back. */
export function TmdbKeyField() {
  const id = useId()
  const hintId = `${id}-hint`
  const errorId = `${id}-error`
  const paused = usePaused()
  const [mode, setMode] = useState<Mode>("empty")
  const [value, setValue] = useState("")
  const [saving, setSaving] = useState(false)
  const [invalid, setInvalid] = useState(false)

  useEffect(() => {
    let gone = false
    void apiFetch("/api/policy", { cache: "no-store" })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}))
        if (!gone && res.ok && readKeySet(data)) setMode("saved")
      })
      .catch(() => undefined)
    return () => {
      gone = true
    }
  }, [])

  async function save(tmdbKey: string) {
    setSaving(true)
    setInvalid(false)
    try {
      const res = await apiFetch("/api/policy", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tmdbKey }),
      })
      const data = (await res.json().catch(() => ({}))) as LineupPolicyResponse | InvalidTmdbKey
      if (res.status === 400 && "error" in data && data.error === "invalid_tmdb_key") {
        setInvalid(true)
        return
      }
      if (!res.ok) throw new Error("save failed")
      setValue("")
      setMode(readKeySet(data) ? "saved" : "empty")
    } catch {
      setInvalid(true)
    } finally {
      setSaving(false)
    }
  }

  if (mode === "saved") {
    return (
      <div className="ns-tmdb space-y-2">
        <Label htmlFor={id}>
          TMDB key <span className="font-normal text-[var(--ns-muted)]">optional</span>
        </Label>
        <p id={id} className="text-sm text-[var(--ns-muted)]">
          key saved
        </p>
        <div className="ns-tmdb-actions">
          <button
            type="button"
            className="ns-tmdb-action min-h-11 text-[var(--ns-link)] underline underline-offset-4"
            disabled={paused || saving}
            onClick={() => {
              setMode("replace")
              setInvalid(false)
              setValue("")
            }}
          >
            replace
          </button>
          <button
            type="button"
            className="ns-tmdb-action min-h-11 text-[var(--ns-link)] underline underline-offset-4"
            disabled={paused || saving}
            onClick={() => void save("")}
          >
            remove
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="ns-tmdb space-y-2">
      <Label htmlFor={id}>
        TMDB key <span className="font-normal text-[var(--ns-muted)]">optional</span>
      </Label>
      <div className="ns-tmdb-row">
        <input
          id={id}
          className="h-11 w-full min-w-0 rounded-xl border-[1.5px] border-input bg-[var(--ns-panel)] px-3.5 py-1 text-base outline-none md:text-sm"
          type="password"
          autoComplete="off"
          value={value}
          disabled={paused || saving}
          aria-describedby={invalid ? `${hintId} ${errorId}` : hintId}
          aria-invalid={invalid || undefined}
          onChange={(e) => {
            setValue(e.target.value)
            setInvalid(false)
          }}
        />
        <button
          type="button"
          className="ns-key ns-tmdb-save gap-1.5 px-4 text-sm"
          disabled={paused || saving || value.trim() === ""}
          onClick={() => void save(value.trim())}
        >
          {saving ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : null}
          Save
        </button>
      </div>
      <p id={hintId} className="text-xs text-[var(--ns-muted)]">
        only needed if upcoming dates stop loading
      </p>
      {invalid ? (
        <p id={errorId} className="text-xs text-[var(--ns-warn)]" role="alert">
          that key didn&apos;t work
        </p>
      ) : null}
      {mode === "replace" ? (
        <button
          type="button"
          className="ns-tmdb-text min-h-11 text-sm text-[var(--ns-link)] underline underline-offset-4"
          disabled={saving}
          onClick={() => {
            setMode("saved")
            setValue("")
            setInvalid(false)
          }}
        >
          Cancel
        </button>
      ) : null}
    </div>
  )
}
