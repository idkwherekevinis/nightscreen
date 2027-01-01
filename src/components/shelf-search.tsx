"use client"

import { useEffect, useRef, useState } from "react"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { useDraft } from "@/hooks/use-draft"
import { apiErrorMessage, apiFetch } from "@/lib/api"
import type { AllowlistedShow } from "@/lib/types"

type SearchHit = {
  id: string
  imdb_id?: string
  type: "series" | "movie"
  name: string
  poster?: string
  releaseInfo?: string
}

export async function addToShelf(imdbId: string): Promise<{ show: AllowlistedShow; shows: AllowlistedShow[] }> {
  const res = await apiFetch("/api/shows", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ imdbId }),
  })
  const data = await res.json()
  if (!res.ok) throw new Error(apiErrorMessage(data, "Could not add show"))
  return data
}

export function useShelfSearch(draftKey: string) {
  const [query, setQuery] = useDraft(draftKey, "")
  const [results, setResults] = useState<SearchHit[]>([])
  const [searchedFor, setSearchedFor] = useState<string | null>(null)
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const trimmedQuery = query.trim()

  useEffect(() => {
    // Short queries just hide the results (see searchActive in ShelfSearch).
    if (trimmedQuery.length < 2) return
    const handle = setTimeout(() => {
      setSearching(true)
      void apiFetch(`/api/search?q=${encodeURIComponent(trimmedQuery)}`)
        .then(async (res) => {
          const data = await res.json().catch(() => ({}))
          if (!res.ok) throw new Error(apiErrorMessage(data, "Search failed"))
          setResults(data.results ?? [])
          setSearchError(null)
        })
        .catch(() => {
          setResults([])
          setSearchError("Couldn't search right now. Check your connection and try again.")
        })
        .finally(() => {
          setSearching(false)
          setSearchedFor(trimmedQuery)
        })
    }, 280)
    return () => clearTimeout(handle)
  }, [trimmedQuery])

  function clear() {
    setQuery("")
    setResults([])
    setSearchedFor(null)
    // The button that was pressed is gone or disabled now.
    inputRef.current?.focus()
  }

  return { query, setQuery, results, searchedFor, searching, searchError, inputRef, clear }
}

export function ShelfSearch({
  id,
  search,
  shows,
  pending,
  error,
  onAdd,
}: {
  id: string
  search: ReturnType<typeof useShelfSearch>
  shows: AllowlistedShow[]
  pending: boolean
  /** Why the last add failed. */
  error: string | null
  onAdd: (imdbId: string) => void
}) {
  const { query, setQuery, results, searchedFor, searching, searchError, inputRef } = search
  const trimmedQuery = query.trim()
  const searchActive = trimmedQuery.length >= 2
  const noResults =
    searchActive && !searching && !searchError && searchedFor === trimmedQuery && results.length === 0

  return (
    <div className="space-y-2">
      <Label htmlFor={id}>Search shows and films</Label>
      <Input
        id={id}
        ref={inputRef}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          // Inside a form, Enter would submit it.
          if (e.key === "Enter") e.preventDefault()
        }}
        placeholder="Search shows and films…"
        autoComplete="off"
      />
      {searchActive && searching ? (
        <p className="text-xs text-[var(--ns-muted)]" role="status">
          Searching…
        </p>
      ) : null}
      {searchActive && searchError ? (
        <p className="text-xs text-[var(--ns-warn)]" role="status">
          {searchError}
        </p>
      ) : null}
      {noResults ? (
        <p className="break-words text-xs text-[var(--ns-muted)]" role="status">
          No matches for &ldquo;{trimmedQuery}&rdquo;.
        </p>
      ) : null}
      {error ? (
        <p className="break-words text-xs text-[var(--ns-warn)]" role="alert">
          {error}
        </p>
      ) : null}
      {searchActive && results.length > 0 && (
        <ul className="ns-results max-h-72 overflow-auto">
          {results.map((hit) => {
            const imdbId = hit.imdb_id || hit.id
            const already = shows.some((s) => s.imdbId === imdbId)
            return (
              <li key={hit.id}>
                <button
                  type="button"
                  disabled={already || pending}
                  onClick={() => onAdd(imdbId)}
                  className="ns-result-row"
                >
                  <span className="min-w-0 flex-1 truncate text-left">
                    {hit.name}
                    <span className="text-[var(--ns-muted)]">
                      {" "}
                      · {hit.type === "movie" ? "Film" : "Show"}
                      {hit.releaseInfo ? ` · ${hit.releaseInfo}` : ""}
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
