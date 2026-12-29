"use client"

import { useEffect, useState } from "react"
import { RotateCcw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { PosterArt } from "@/components/poster-art"
import { apiErrorMessage, apiFetch } from "@/lib/api"
import type { DiscoverHit, DiscoverSort, DiscoverType } from "@/lib/discover"

const TYPES: { value: DiscoverType; label: string }[] = [
  { value: "all", label: "Everything" },
  { value: "series", label: "Shows" },
  { value: "movie", label: "Films" },
  { value: "anime", label: "Anime" },
]

const SORTS: { value: DiscoverSort; label: string }[] = [
  { value: "popular", label: "Popular" },
  { value: "year", label: "Newest" },
]

const GENRES = [
  "Action",
  "Adventure",
  "Animation",
  "Comedy",
  "Crime",
  "Documentary",
  "Drama",
  "Fantasy",
  "Horror",
  "Mystery",
  "Romance",
  "Sci-Fi",
  "Thriller",
]

export function Discover({
  addedImdbIds,
  disabled,
  onAdd,
}: {
  addedImdbIds: Set<string>
  disabled: boolean
  onAdd: (imdbId: string) => void
}) {
  const [type, setType] = useState<DiscoverType>("all")
  const [genre, setGenre] = useState("")
  const [sort, setSort] = useState<DiscoverSort>("popular")
  const [hits, setHits] = useState<DiscoverHit[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false
    const params = new URLSearchParams({ type, sort, limit: "40", ...(genre ? { genre } : {}) })
    void apiFetch(`/api/discover?${params}`)
      .then(async (res) => {
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(apiErrorMessage(data, "Failed to load discovery"))
        if (!cancelled) {
          setHits(data.results ?? [])
          setError(null)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setHits([])
          setError("Couldn't load the list right now.")
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [type, genre, sort, attempt])

  function change(update: () => void) {
    setLoading(true)
    update()
  }

  return (
    <div className="space-y-2">
      <p className="text-sm font-medium leading-none">Discover</p>
      <div className="flex flex-wrap gap-2">
        <select
          aria-label="Type"
          className="ns-select w-auto"
          value={type}
          onChange={(e) => change(() => setType(e.target.value as DiscoverType))}
        >
          {TYPES.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </select>
        <select
          aria-label="Genre"
          className="ns-select w-auto"
          value={genre}
          onChange={(e) => change(() => setGenre(e.target.value))}
        >
          <option value="">Any genre</option>
          {GENRES.map((g) => (
            <option key={g} value={g}>
              {g}
            </option>
          ))}
        </select>
        <select
          aria-label="Sort"
          className="ns-select w-auto"
          value={sort}
          onChange={(e) => change(() => setSort(e.target.value as DiscoverSort))}
        >
          {SORTS.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
      </div>
      {loading && (
        <p className="text-xs text-[var(--ns-muted)]" role="status">
          Loading…
        </p>
      )}
      {!loading && error ? (
        <div className="flex flex-wrap items-center gap-3" role="status">
          <p className="text-xs text-[var(--ns-warn)]">{error}</p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setLoading(true)
              setError(null)
              setAttempt((n) => n + 1)
            }}
          >
            <RotateCcw /> Try again
          </Button>
        </div>
      ) : null}
      {!loading && !error && hits.length === 0 ? (
        <p className="text-xs text-[var(--ns-muted)]" role="status">
          Nothing matches.
        </p>
      ) : null}
      {!loading && hits.length > 0 && (
        <ul className="ns-results max-h-72 overflow-auto">
          {hits.map((hit, idx) => {
            const already = addedImdbIds.has(hit.imdbId)
            return (
              <li key={hit.imdbId}>
                <button
                  type="button"
                  disabled={already || disabled}
                  onClick={() => onAdd(hit.imdbId)}
                  className="ns-result-row"
                >
                  <span className="w-6 shrink-0 text-xs text-[var(--ns-muted)]">{idx + 1}</span>
                  <span className="relative size-9 shrink-0 overflow-hidden bg-[var(--ns-panel-2)]">
                    <PosterArt src={hit.poster} name={hit.name} sizes="36px" textClass="text-sm" />
                  </span>
                  <span className="min-w-0 flex-1 truncate text-left">
                    {hit.name}
                    <span className="text-[var(--ns-muted)]">
                      {` · ${hit.type === "movie" ? "Film" : "Show"}`}
                      {hit.year ? ` · ${hit.year}` : ""}
                      {hit.score != null ? ` · ${hit.score}` : ""}
                    </span>
                  </span>
                  <span className="text-xs text-[var(--ns-link)]">{already ? "Added" : "Add"}</span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
