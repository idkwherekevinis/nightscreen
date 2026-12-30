"use client"

import { useEffect, useRef, useState, type RefObject } from "react"
import { CalendarDays, Ellipsis, Search } from "lucide-react"
import { PosterArt } from "@/components/poster-art"
import { usePoll } from "@/hooks/use-poll"
import { apiErrorMessage, apiFetch } from "@/lib/api"
import { channelsForShow } from "@/lib/channels"
import {
  dateHeading,
  groupUpcoming,
  upcomingSentence,
  updatedCaption,
} from "@/lib/lineup-ui"
import type {
  UpcomingEvent,
  UpcomingMatch,
  UpcomingMatchResponse,
  UpcomingResponse,
} from "@/lib/lineup-contract"
import type { AllowlistedShow, AppStore } from "@/lib/types"

type Load = "loading" | "ready" | "error"

export function UpcomingPanel({
  store,
  now,
  onNotice,
  enabled = true,
}: {
  store: AppStore
  now: Date
  onNotice: (text: string, undo?: () => void) => void
  enabled?: boolean
}) {
  const [load, setLoad] = useState<Load>("loading")
  const [data, setData] = useState<UpcomingResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [menu, setMenu] = useState<string | null>(null)
  const [fixing, setFixing] = useState<{ event: UpcomingEvent; query: string; selected: string | null } | null>(null)
  const [results, setResults] = useState<UpcomingMatch[]>([])
  const searchRef = useRef<HTMLInputElement>(null)

  async function refresh() {
    try {
      const res = await apiFetch("/api/upcoming", { cache: "no-store" })
      const body = await res.json().catch(() => ({}))
      if (res.status === 502 || body?.error === "upcoming_unavailable") {
        if (data?.events.length) {
          setData({ ...data, stale: true })
          setLoad("ready")
          setError("Couldn't load upcoming dates")
          return
        }
        throw new Error("Couldn't load upcoming dates")
      }
      if (!res.ok) throw new Error(apiErrorMessage(body, "Couldn't load upcoming dates"))
      setData(body as UpcomingResponse)
      setError(null)
      setLoad("ready")
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load upcoming dates")
      setLoad(data ? "ready" : "error")
    }
  }

  usePoll(() => refresh(), 60_000, { enabled })

  useEffect(() => {
    if (!fixing) return
    searchRef.current?.focus()
    const q = fixing.query.trim()
    if (!q) return
    const handle = setTimeout(() => {
      void apiFetch(`/api/upcoming/match?q=${encodeURIComponent(q)}`)
        .then(async (res) => {
          const body = (await res.json().catch(() => ({}))) as UpcomingMatchResponse
          setResults(body.results ?? [])
        })
        .catch(() => setResults([]))
    }, 200)
    return () => clearTimeout(handle)
  }, [fixing])

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return
      if (fixing) {
        e.preventDefault()
        const key = eventKey(fixing.event)
        setFixing(null)
        queueMicrotask(() => document.querySelector<HTMLElement>(`[data-event-menu="${CSS.escape(key)}"]`)?.focus())
      } else if (menu) {
        e.preventDefault()
        const key = menu
        setMenu(null)
        queueMicrotask(() => document.querySelector<HTMLElement>(`[data-event-menu="${CSS.escape(key)}"]`)?.focus())
      }
    }
    function onClick(e: MouseEvent) {
      if (!(e.target as HTMLElement | null)?.closest?.(".ns-up-menu-wrap")) setMenu(null)
    }
    document.addEventListener("keydown", onKey)
    document.addEventListener("click", onClick)
    return () => {
      document.removeEventListener("keydown", onKey)
      document.removeEventListener("click", onClick)
    }
  }, [fixing, menu])

  async function saveMatch(showId: string, catalogId: string | null, previous: string | null) {
    const res = await apiFetch(`/api/upcoming/match/${encodeURIComponent(showId)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ catalogId }),
    })
    if (!res.ok) throw new Error("Couldn't save that match")
    setFixing(null)
    setMenu(null)
    await refresh()
    const title = store.shows.find((s) => s.id === showId)?.name ?? "this show"
    onNotice(catalogId ? `Matched ${title}.` : `Restored automatic match for ${title}.`, () => {
      void saveMatch(showId, catalogId ? null : previous, catalogId)
    })
  }

  const events = (data?.events ?? []).filter((event) => store.shows.some((show) => show.id === event.showId || show.imdbId === event.imdbId))
  const groups = groupUpcoming(events, now)
  const caption = updatedCaption(data?.refreshedAt ?? null, now)

  return (
    <aside id="lt-upcoming" className="ns-panel ns-upcoming" aria-labelledby="lt-up-title" aria-busy={load === "loading"}>
      <div className="ns-up-head">
        <div>
          <h2 id="lt-up-title" className="ns-title">
            Upcoming
          </h2>
          <p>New seasons and finales from your whole shelf</p>
          {load !== "loading" && caption ? <p className="ns-up-updated">{caption}</p> : null}
        </div>
      </div>
      {!enabled ? (
        <p className="text-sm text-[var(--ns-muted)]">Update Nightscreen to load upcoming dates.</p>
      ) : load === "loading" ? (
        <>
          <div className="ns-up-events" aria-hidden>
            {["upcoming-loading-1", "upcoming-loading-2", "upcoming-loading-3", "upcoming-loading-4"].map((id) => (
              <div key={id} className="ns-up-event">
                <span className="ns-skel ns-skel-poster" />
                <span className="ns-skel-lines">
                  <span className="ns-skel" />
                  <span className="ns-skel" />
                  <span className="ns-skel" />
                </span>
              </div>
            ))}
          </div>
          <p className="sr-only" role="status">
            Loading upcoming dates
          </p>
        </>
      ) : load === "error" ? (
        <div className="ns-up-empty" role="alert">
          <h3 className="ns-title">Couldn&apos;t load upcoming dates</h3>
          <p>Your lineup still plays as planned. Try loading the dates again.</p>
            <button
              type="button"
              className="ns-key ns-lineup-btn"
              onClick={() => {
                setLoad("loading")
                void refresh()
              }}
            >
            Try again
          </button>
        </div>
      ) : groups.thisMonth.length + groups.later.length === 0 ? (
        <div className="ns-up-empty">
          <CalendarDays aria-hidden />
          <p>No new seasons announced for your shelf yet.</p>
        </div>
      ) : (
        <>
          {data?.stale || error ? (
            <p className="ns-up-stale" role="status">
              These dates may be out of date.
            </p>
          ) : null}
          {(
            [
              ["This month", groups.thisMonth],
              ["Later", groups.later],
            ] as const
          )
            .filter(([, list]) => list.length)
            .map(([name, list]) => (
              <div key={name} className="ns-up-group">
                <h3 className="ns-kicker">{name}</h3>
                <ul className="ns-up-events">
                  {list.map((event) => {
                    const show = store.shows.find((s) => s.id === event.showId || s.imdbId === event.imdbId)
                    const key = eventKey(event)
                    return (
                      <li key={key} className="ns-up-event">
                        <span className="ns-poster ns-up-poster">
                          <PosterArt src={show?.poster} name={show?.name ?? event.title} sizes="48px" textClass="text-xs" />
                        </span>
                        <div className="ns-up-info">
                          <p className="ns-up-what">{wrapDates(upcomingSentence(event, now))}</p>
                          <p className="ns-up-source">
                            {channelNames(store, show)}
                            {event.matchOverridden ? " · Match corrected" : ""}
                          </p>
                        </div>
                        <div className="ns-up-menu-wrap">
                          <button
                            type="button"
                            className="ns-up-more"
                            data-event-menu={key}
                            aria-label={`More options for ${show?.name ?? event.title}`}
                            aria-haspopup="menu"
                            aria-expanded={menu === key}
                            onClick={(e) => {
                              e.stopPropagation()
                              setMenu((cur) => (cur === key ? null : key))
                              setFixing(null)
                            }}
                          >
                            <Ellipsis aria-hidden />
                          </button>
                          {menu === key ? (
                            <div className="ns-up-menu" role="menu">
                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                  setMenu(null)
                                  setFixing({ event, query: "", selected: null })
                                  setResults([])
                                }}
                              >
                                Fix match
                              </button>
                            </div>
                          ) : null}
                        </div>
                        {fixing && eventKey(fixing.event) === key ? (
                          <MatchPanel
                            event={event}
                            showName={show?.name ?? event.title}
                            query={fixing.query}
                            selected={fixing.selected}
                            results={results}
                            searchRef={searchRef}
                            onQuery={(query) => {
                              setFixing({ ...fixing, query })
                              if (!query.trim()) setResults([])
                            }}
                            onSelect={(selected) => setFixing({ ...fixing, selected })}
                            onSave={() => {
                              if (fixing.selected) void saveMatch(event.showId, fixing.selected, event.matchOverridden ? event.catalogId : null)
                            }}
                            onCancel={() => setFixing(null)}
                            onReset={() => void saveMatch(event.showId, null, event.catalogId)}
                          />
                        ) : null}
                      </li>
                    )
                  })}
                </ul>
              </div>
            ))}
        </>
      )}
      <p className="sr-only">{dateHeading(now)}</p>
    </aside>
  )
}

function MatchPanel({
  event,
  showName,
  query,
  selected,
  results,
  searchRef,
  onQuery,
  onSelect,
  onSave,
  onCancel,
  onReset,
}: {
  event: UpcomingEvent
  showName: string
  query: string
  selected: string | null
  results: UpcomingMatch[]
  searchRef: RefObject<HTMLInputElement | null>
  onQuery: (query: string) => void
  onSelect: (id: string) => void
  onSave: () => void
  onCancel: () => void
  onReset: () => void
}) {
  const current = results.find((row) => row.catalogId === event.catalogId)
  return (
    <div className="ns-match" role="group" aria-label={`Fix match for ${showName}`}>
      <h4>Fix match</h4>
      <p>
        News for {showName} currently comes from <strong>{current?.title ?? event.title}</strong>.
      </p>
      <label className="ns-lineup-search">
        <Search aria-hidden />
        <span className="sr-only">Search for the right show</span>
        <input
          ref={searchRef}
          id="lt-match-search"
          type="search"
          autoComplete="off"
          placeholder="Search shows"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
        />
      </label>
      <div className="ns-results ns-match-results" id="lt-match-results">
        {!query.trim() ? (
          <div className="ns-lineup-none">
            <p>Type a title to search.</p>
          </div>
        ) : results.length === 0 ? (
          <div className="ns-lineup-none">
            <p>No shows match &quot;{query}&quot;.</p>
          </div>
        ) : (
          results.map((row) => (
            <button
              key={row.catalogId}
              type="button"
              className="ns-result-row ns-match-choice"
              data-match={row.catalogId}
              aria-pressed={selected === row.catalogId}
              onClick={() => onSelect(row.catalogId)}
            >
              <span>
                <span className="ns-lineup-name">{row.title}</span>
                <span className="ns-lineup-meta">
                  {[row.year, row.catalogId === event.catalogId ? "Current match" : ""].filter(Boolean).join(" · ")}
                </span>
              </span>
            </button>
          ))
        )}
      </div>
      <div className="ns-match-actions">
        <button
          type="button"
          className="ns-key ns-key-hl ns-lineup-btn"
          data-action="save-match"
          disabled={!selected || selected === event.catalogId}
          onClick={onSave}
        >
          Save match
        </button>
        <button type="button" className="ns-key ns-lineup-btn" data-action="cancel-match" onClick={onCancel}>
          Cancel
        </button>
      </div>
      {event.matchOverridden ? (
        <button type="button" className="ns-lineup-link ns-match-reset" data-action="reset-match" onClick={onReset}>
          Use automatic match
        </button>
      ) : null}
    </div>
  )
}

export function eventKey(event: UpcomingEvent) {
  return `${event.showId}|${event.season}|${event.date}|${event.precision}|${event.finale ? "finale" : "start"}`
}

function channelNames(store: AppStore, show: AllowlistedShow | undefined) {
  if (!show) return "Your shelf"
  const names = channelsForShow(store.channels, show).map((channel) => channel.name)
  return names.length ? names.join(", ") : "Your shelf"
}

function wrapDates(text: string) {
  const match = text.match(/^(.*?)((?:Sun|Mon|Tue|Wed|Thu|Fri|Sat) (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d+|(?:January|February|March|April|May|June|July|August|September|October|November|December) \d{4}|coming in \d{4}|in \d{4})(.*)$/)
  if (!match) return text
  return (
    <>
      {match[1]}
      <span className="ns-nowrap">{match[2]}</span>
      {match[3]}
    </>
  )
}
