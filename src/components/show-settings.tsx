"use client"

import { useId, useState } from "react"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Button } from "@/components/ui/button"
import { usePaused } from "@/components/session"
import { useDraft } from "@/hooks/use-draft"
import {
  MAX_BINGE,
  MIN_BINGE,
  effectiveOrder,
  formatSeasons,
  parseSeasonText,
  type SettingsPatch,
} from "@/lib/show-settings"
import type { AllowlistedShow, PlaybackPolicy } from "@/lib/types"

const BINGE_CHOICES = Array.from({ length: MAX_BINGE - MIN_BINGE + 1 }, (_, i) => MIN_BINGE + i)

/**
 * One show's own settings, under its row on the shelf: which seasons, in
 * order or random, and how many episodes in a row. "Same as Behavior" leaves
 * the show following the panel-wide settings.
 */
export function ShowSettings({
  show,
  policy,
  id,
  onPatch,
  onError,
}: {
  show: AllowlistedShow
  policy: PlaybackPolicy
  /** For the expander's aria-controls. */
  id: string
  onPatch: (patch: SettingsPatch) => Promise<void>
  onError: (err: Error) => void
}) {
  const base = useId()
  const paused = usePaused()
  const [seasonError, setSeasonError] = useState<string | null>(null)
  // null while not editing, so changes from elsewhere show straight away.
  const [seasonDraft, setSeasonDraft] = useDraft<string | null>(`seasons.${show.id}`, null)
  const excluded = show.excludedEpisodes?.length ?? 0
  const globalOrder = effectiveOrder({}, policy) === "inOrder" ? "in order" : "random"
  const isFilm = show.kind === "movie"

  function commitSeasons() {
    if (seasonDraft === null) return
    if (seasonDraft.trim() === formatSeasons(show)) {
      setSeasonDraft(null)
      return
    }
    const parsed = parseSeasonText(seasonDraft)
    if ("error" in parsed) {
      setSeasonError(parsed.error)
      return
    }
    setSeasonError(null)
    void onPatch(parsed)
      .then(() => setSeasonDraft(null))
      .catch((err: unknown) => setSeasonError(err instanceof Error ? err.message : "Couldn't save"))
  }

  return (
    <div
      id={id}
      className="grid w-full basis-full gap-4 border border-[var(--ns-line)] rounded-xl bg-[var(--ns-panel-2)] p-3 sm:grid-cols-3"
    >
      {!isFilm ? (
        <>
          <div className="space-y-1.5">
            <Label htmlFor={`${base}-seasons`}>Seasons</Label>
            <Input
              id={`${base}-seasons`}
              value={seasonDraft ?? formatSeasons(show)}
              placeholder="all"
              inputMode="text"
              aria-describedby={`${base}-seasons-hint`}
              aria-invalid={seasonError ? true : undefined}
              onChange={(e) => {
                setSeasonDraft(e.target.value)
                setSeasonError(null)
              }}
              onBlur={commitSeasons}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitSeasons()
                if (e.key === "Escape") {
                  setSeasonDraft(null)
                  setSeasonError(null)
                }
              }}
            />
            <p
              id={`${base}-seasons-hint`}
              className={`text-xs ${seasonError ? "text-[var(--ns-warn)]" : "text-[var(--ns-muted)]"}`}
            >
              {seasonError ?? "Blank for all, or 2, 1-3, 3+, up to 3 or 1,3,5."}
            </p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={`${base}-order`}>Order</Label>
            <select
              id={`${base}-order`}
              className="ns-select"
              value={show.order ?? ""}
              disabled={paused}
              onChange={(e) => {
                const value = e.target.value
                void onPatch({ order: value === "inOrder" || value === "random" ? value : null }).catch(onError)
              }}
            >
              <option value="">Same as Behavior ({globalOrder})</option>
              <option value="inOrder">In order</option>
              <option value="random">Random</option>
            </select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={`${base}-binge`}>Episodes in a row</Label>
            <select
              id={`${base}-binge`}
              className="ns-select"
              value={show.bingeCount ?? ""}
              disabled={paused}
              onChange={(e) => {
                const value = e.target.value
                void onPatch({ bingeCount: value === "" ? null : Number(value) }).catch(onError)
              }}
            >
              <option value="">Same as Behavior ({policy.bingeCount})</option>
              {BINGE_CHOICES.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </div>
        </>
      ) : null}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-[var(--ns-muted)] sm:col-span-3">
        <span role="status">
          {excluded === 0
            ? "No episodes skipped for good."
            : `${excluded} episode${excluded === 1 ? "" : "s"} never picked (Not this one → Never).`}
        </span>
        {excluded > 0 ? (
          <Button
            size="xs"
            variant="outline"
            disabled={paused}
            onClick={() => {
              void onPatch({ excludedEpisodes: [] }).catch(onError)
            }}
          >
            Clear
          </Button>
        ) : null}
      </div>
    </div>
  )
}
