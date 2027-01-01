"use client"

import { useEffect, useId, useRef, useState } from "react"
import { Label } from "@/components/ui/label"
import { usePaused } from "@/components/session"
import {
  fetchDisplays,
  isOpenOnDisconnected,
  openOnChoices,
  saveOpenOn,
  type DisplaysResponse,
} from "@/lib/displays-client"

const SAVE_FAILED = "Couldn't save, try again"

/**
 * Which monitor mpv opens on. Loads the display list when settings opens,
 * and saves as soon as the select changes.
 */
export function OpenOnField() {
  const id = useId()
  const hintId = `${id}-hint`
  const paused = usePaused()
  const confirmedOpenOn = useRef<string | null>(null)
  const inFlight = useRef(false)
  const pendingOpenOn = useRef<string | null | undefined>(undefined)
  const [state, setState] = useState<DisplaysResponse | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [unsaved, setUnsaved] = useState<string | null | undefined>(undefined)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let gone = false
    void fetchDisplays()
      .then((next) => {
        if (gone) return
        confirmedOpenOn.current = next.openOn
        setState(next)
        setUnsaved(undefined)
        setLoadError(null)
        setSaveError(null)
      })
      .catch((err: unknown) => {
        if (gone) return
        setLoadError(err instanceof Error ? err.message : "Couldn't load displays.")
      })
      .finally(() => {
        if (!gone) setLoading(false)
      })
    return () => {
      gone = true
    }
  }, [])

  const displays = state?.displays ?? []
  const openOn = state?.openOn ?? null
  const disconnected = isOpenOnDisconnected(displays, openOn)
  const choices = openOnChoices(displays, openOn)
  const selectValue = openOn ?? ""

  async function pumpSaves() {
    if (inFlight.current || pendingOpenOn.current === undefined) return
    const next = pendingOpenOn.current
    pendingOpenOn.current = undefined
    inFlight.current = true
    try {
      const result = await saveOpenOn(next)
      confirmedOpenOn.current = result.openOn
      if (pendingOpenOn.current === undefined) setState(result)
    } catch {
      if (pendingOpenOn.current === undefined) {
        const revertTo = confirmedOpenOn.current
        setState((prev) => (prev ? { ...prev, openOn: revertTo } : prev))
        setUnsaved(next)
        setSaveError(SAVE_FAILED)
      }
    } finally {
      inFlight.current = false
      if (pendingOpenOn.current !== undefined) void pumpSaves()
    }
  }

  function save(next: string | null) {
    setState((prev) => (prev ? { ...prev, openOn: next } : { displays: [], openOn: next }))
    setUnsaved(undefined)
    setSaveError(null)
    pendingOpenOn.current = next
    void pumpSaves()
  }

  const unsavedLabel =
    unsaved === undefined
      ? null
      : unsaved == null
        ? "Automatic"
        : (choices.find((choice) => choice.value === unsaved)?.label ?? unsaved)

  const describedBy = disconnected || loadError || saveError ? hintId : undefined

  return (
    <div className="space-y-2">
      <Label htmlFor={id}>Open on</Label>
      <select
        id={id}
        className="ns-select ns-select-ellipsis"
        value={selectValue}
        disabled={paused || loading || !!loadError}
        aria-describedby={describedBy}
        onChange={(e) => {
          const value = e.target.value
          void save(value === "" ? null : value)
        }}
      >
        {choices.map((choice) => (
          <option key={choice.value || "automatic"} value={choice.value}>
            {choice.label}
          </option>
        ))}
      </select>
      {loadError ? (
        <p id={hintId} className="text-xs text-[var(--ns-warn)]" role="alert">
          {loadError}
        </p>
      ) : null}
      {saveError ? (
        <p id={hintId} className="text-xs text-[var(--ns-warn)]" role="alert">
          {saveError}
        </p>
      ) : null}
      {disconnected ? (
        <p id={saveError || loadError ? undefined : hintId} className="text-xs text-[var(--ns-muted)]">
          Not connected, using automatic
        </p>
      ) : null}
      {unsaved !== undefined ? (
        <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-[var(--ns-muted)]">
          <span className="break-words [overflow-wrap:anywhere]">Not saved: {unsavedLabel || "blank"}.</span>
          <button
            type="button"
            className="text-[var(--ns-link)] underline underline-offset-4 disabled:opacity-50"
            disabled={paused}
            onClick={() => void save(unsaved)}
          >
            Save again
          </button>
          <button
            type="button"
            className="text-[var(--ns-link)] underline underline-offset-4"
            onClick={() => {
              setUnsaved(undefined)
              setSaveError(null)
            }}
          >
            Discard
          </button>
        </p>
      ) : null}
    </div>
  )
}
