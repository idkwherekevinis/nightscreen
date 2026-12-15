"use client"

import { useCallback, useEffect, useId, useRef, useState, useTransition } from "react"
import dynamic from "next/dynamic"
import Link from "next/link"
import {
  Check,
  Copy,
  LoaderCircle,
  Radio,
  SkipForward,
  Square,
  Play,
  Trash2,
  Shuffle,
  SlidersHorizontal,
  RotateCcw,
  Smartphone,
  Star,
  TriangleAlert,
  WifiOff,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Badge } from "@/components/ui/badge"
import { Separator } from "@/components/ui/separator"
import { Channels } from "@/components/channels"
import { NotThisOne } from "@/components/not-this-one"
import { PlayerBar } from "@/components/player-bar"
import { ShowSettings } from "@/components/show-settings"
import { SleepTimer } from "@/components/sleep-timer"
import { SystemCheck } from "@/components/system-check"
import { ToggleRow } from "@/components/toggle-row"
import { PosterArt } from "@/components/poster-art"
import { usePoll } from "@/hooks/use-poll"
import { goToUnlockIfLocked } from "@/lib/locked"
import { activeChannel, channelsForShow, enabledInChannel } from "@/lib/channels"
import type { HealthReport } from "@/lib/health"
import { effectiveOrder, type SettingsPatch } from "@/lib/show-settings"
import type { AllowlistedShow, AppStore, PlaybackPolicy } from "@/lib/types"

// Below the fold: load after the first paint.
const StreamSources = dynamic(
  () => import("@/components/stream-sources").then((m) => m.StreamSources),
  {
    loading: () => (
      <div className="ns-panel p-5 md:p-6" aria-hidden>
        <p className="font-display text-3xl uppercase leading-none text-[var(--ns-ink)]">
          Stream sources
        </p>
        <p className="mt-2 text-sm text-[var(--ns-muted)]">Loading sources…</p>
      </div>
    ),
  },
)
const ShelfTransfer = dynamic(
  () => import("@/components/shelf-transfer").then((m) => m.ShelfTransfer),
  { loading: () => <div className="h-8" aria-hidden /> },
)

type SearchHit = {
  id: string
  imdb_id?: string
  type: "series" | "movie"
  name: string
  poster?: string
  releaseInfo?: string
}

type TopAnimeHit = {
  anilistId: number
  imdbId: string
  name: string
  poster?: string
  score?: number
  popularity?: number
  year?: number
  format?: string
}

const STATUS_POLL_MS = 4000
/** Failed status polls in a row before we say the connection is lost. */
const FAILS_BEFORE_LOST = 2

export function Dashboard({
  initial,
  remoteUrls = [],
}: {
  initial: AppStore
  remoteUrls?: string[]
}) {
  const [store, setStore] = useState(initial)
  const [query, setQuery] = useState("")
  const [results, setResults] = useState<SearchHit[]>([])
  const [searchedFor, setSearchedFor] = useState<string | null>(null)
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [topAnime, setTopAnime] = useState<TopAnimeHit[]>([])
  const [topLoading, setTopLoading] = useState(true)
  const [topError, setTopError] = useState<string | null>(null)
  const [topAttempt, setTopAttempt] = useState(0)
  const [actionError, setActionError] = useState<string | null>(null)
  const [statusFails, setStatusFails] = useState(0)
  const [setupFailures, setSetupFailures] = useState(0)
  const [pending, startTransition] = useTransition()
  // The shelf row whose settings are open (one at a time keeps the list short).
  const [settingsFor, setSettingsFor] = useState<string | null>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const lastStatusText = useRef<string | null>(null)
  const trimmedQuery = query.trim()
  const searchActive = trimmedQuery.length >= 2

  async function refreshStatus() {
    try {
      const res = await fetch("/api/status", { cache: "no-store" })
      if (goToUnlockIfLocked(res)) return
      if (!res.ok) throw new Error("status failed")
      const text = await res.text()
      setStatusFails(0)
      // Most polls change nothing; skip the re-render when they don't.
      if (text === lastStatusText.current) return
      lastStatusText.current = text
      setStore(JSON.parse(text) as AppStore)
    } catch {
      setStatusFails((n) => n + 1)
    }
  }

  usePoll(refreshStatus, STATUS_POLL_MS, { immediate: false })

  useEffect(() => {
    // topLoading is already true on the first run; Try again sets it.
    let cancelled = false
    void fetch("/api/top-anime?limit=40")
      .then(async (res) => {
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || "Failed to load top anime")
        if (!cancelled) {
          setTopAnime(data.results ?? [])
          setTopError(null)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setTopAnime([])
          setTopError("Couldn't reach AniList.")
        }
      })
      .finally(() => {
        if (!cancelled) setTopLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [topAttempt])

  useEffect(() => {
    // Short queries just hide the results (see searchActive below).
    if (trimmedQuery.length < 2) return
    const handle = setTimeout(() => {
      setSearching(true)
      void fetch(`/api/search?q=${encodeURIComponent(trimmedQuery)}`)
        .then(async (res) => {
          const data = await res.json().catch(() => ({}))
          if (!res.ok) throw new Error(data.error || "Search failed")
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

  const onSetupReport = useCallback((report: HealthReport) => {
    setSetupFailures(report.checks.filter((c) => c.status === "fail").length)
  }, [])

  function runAction(action: string) {
    setActionError(null)
    startTransition(async () => {
      try {
        const res = await fetch("/api/tv", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action }),
        })
        const data = await res.json()
        if (!res.ok) throw new Error(data.error || "Action failed")
        setStore(data)
      } catch (err) {
        setActionError(err instanceof Error ? err.message : "Action failed")
      }
    })
  }

  async function addShow(imdbId: string) {
    setActionError(null)
    startTransition(async () => {
      try {
        const res = await fetch("/api/shows", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ imdbId }),
        })
        const data = await res.json()
        if (!res.ok) throw new Error(data.error || "Could not add show")
        setStore((prev) => ({ ...prev, shows: data.shows }))
        setQuery("")
        setResults([])
        setSearchedFor(null)
        // The button that was pressed is gone or disabled now.
        searchInput.current?.focus()
      } catch (err) {
        setActionError(err instanceof Error ? err.message : "Could not add show")
      }
    })
  }

  async function patchShow(id: string, patch: Partial<AllowlistedShow> | SettingsPatch) {
    const res = await fetch(`/api/shows/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    })
    const data = await res.json()
    if (!res.ok) throw new Error(data.error || "Update failed")
    setStore((prev) => ({ ...prev, shows: data.shows }))
  }

  async function removeShow(id: string) {
    const res = await fetch(`/api/shows/${encodeURIComponent(id)}`, {
      method: "DELETE",
    })
    const data = await res.json()
    if (!res.ok) throw new Error(data.error || "Remove failed")
    setStore((prev) => ({ ...prev, shows: data.shows }))
    // The show also left its channels: fetch them as the server has them now.
    if (store.channels?.length) void refreshStatus()
  }

  async function savePolicy(patch: Partial<PlaybackPolicy>) {
    // Optimistic UI so toggles feel instant / don't look stuck.
    setStore((prev) => ({ ...prev, policy: { ...prev.policy, ...patch } }))
    const res = await fetch("/api/policy", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    })
    const data = await res.json()
    if (!res.ok) throw new Error(data.error || "Policy update failed")
    setStore((prev) => ({ ...prev, policy: data.policy }))
  }

  const reportError = (err: Error) => setActionError(err.message)

  const np = store.runtime.nowPlaying
  const npShow = np ? store.shows.find((s) => s.id === np.showId) : undefined
  // Only worth saying when it isn't the usual shuffle.
  const npInOrder = !!npShow && npShow.kind !== "movie" && effectiveOrder(npShow, store.policy) === "inOrder"
  const onAir = store.runtime.running
  const mock = store.policy.mockLaunch
  const channel = activeChannel(store)
  const shelfOnCount = store.shows.filter((s) => s.enabled).length
  // What Start can pick from: the shows that are on in the active channel.
  const enabledCount = enabledInChannel(store, channel)
  const lostConnection = statusFails >= FAILS_BEFORE_LOST
  const errorText = actionError || store.runtime.lastError
  const noResults =
    searchActive && !searching && !searchError && searchedFor === trimmedQuery && results.length === 0

  return (
    <div className="relative min-h-full overflow-hidden">
      <div className="pointer-events-none absolute inset-0 ns-atmosphere" aria-hidden />
      <div className="pointer-events-none absolute inset-0 ns-grain" aria-hidden />

      <p className="sr-only" aria-live="polite">
        {np ? `Now playing ${np.showName}, ${np.label}` : ""}
      </p>

      <header className="relative z-10 mx-auto flex w-full max-w-6xl flex-wrap items-end justify-between gap-6 px-5 pb-2 pt-10 sm:px-6 md:px-10 md:pt-14">
        <div className="min-w-0 space-y-3">
          <p className="ns-kicker motion-safe:animate-in motion-safe:fade-in motion-safe:duration-700">
            Anime TV · in the background
          </p>
          <h1 className="ns-wordmark text-5xl sm:text-6xl md:text-8xl">Nightscreen</h1>
          <p className="max-w-md text-sm text-[var(--ns-muted)] md:text-base">
            Pick your shows once. Nightscreen plays them one after another in
            mpv, hops between them, and keeps going while you get on with your day.
          </p>
        </div>
        <div
          className={`ns-signal shrink-0 ${onAir ? "ns-signal-live" : ""}`}
          aria-live="polite"
        >
          <Radio className="size-4" aria-hidden />
          {onAir ? (mock ? "On air · mock" : "On air") : "Standby"}
        </div>
      </header>

      {lostConnection ? (
        <div className="relative z-10 mx-auto w-full max-w-6xl px-5 pt-4 sm:px-6 md:px-10">
          <p
            className="flex items-center gap-2 border-2 border-[var(--ns-warn)] bg-[var(--ns-panel-2)] px-3 py-2 text-sm text-[var(--ns-warn)]"
            role="status"
          >
            <WifiOff className="size-4 shrink-0" aria-hidden />
            Lost connection, retrying…
          </p>
        </div>
      ) : null}

      <main className="relative z-10 mx-auto grid w-full max-w-6xl grid-cols-1 gap-10 px-5 py-8 sm:px-6 md:px-10 md:py-12 lg:grid-cols-[1.15fr_0.85fr] [&>*]:min-w-0">
        <section className="space-y-6">
          <div className="ns-stage motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2 motion-safe:duration-700">
            {setupFailures > 0 ? (
              <p
                className="mb-5 flex flex-wrap items-center gap-x-2 gap-y-1 border-2 border-[var(--ns-warn)] px-3 py-2 text-sm text-[var(--ns-ink)]"
                role="status"
              >
                <TriangleAlert className="size-4 shrink-0 text-[var(--ns-warn)]" aria-hidden />
                <span>
                  {setupFailures} thing{setupFailures === 1 ? "" : "s"} need
                  {setupFailures === 1 ? "s" : ""} fixing before episodes can play.
                </span>
                <a href="#setup" className="font-bold underline underline-offset-2 hover:text-[var(--ns-hot)]">
                  See Setup
                </a>
              </p>
            ) : null}

            {store.channels?.length || store.shows.length > 0 ? (
              <Channels store={store} onStore={setStore} onError={setActionError} />
            ) : null}

            {np ? (
              <div className="flex flex-col gap-5 sm:flex-row sm:items-stretch">
                <div className="ns-poster relative aspect-[2/3] w-full max-w-[160px] shrink-0 overflow-hidden">
                  <PosterArt
                    src={np.poster}
                    name={np.showName}
                    sizes="160px"
                    priority
                    textClass="text-6xl"
                  />
                </div>
                <div className="flex min-w-0 flex-1 flex-col justify-between gap-4">
                  <div className="min-w-0">
                    <p className="ns-kicker">Now playing</p>
                    <h2 className="mt-3 break-words font-display text-4xl leading-[0.95] text-[var(--ns-ink)] md:text-5xl">
                      <span className="ns-mark">{np.showName}</span>
                    </h2>
                    <p className="mt-3 break-words text-sm text-[var(--ns-muted)]">
                      {np.label}
                      {npShow?.kind === "movie" ? null : ` · ${np.episodeName}`}
                      {npInOrder ? <span className="text-[var(--ns-hot)]"> · in order</span> : null}
                    </p>
                  </div>
                  <PlayerBar
                    key={`${np.episodeId}-${np.startedAt}`}
                    active={onAir}
                    mock={mock}
                    skips={np.skips}
                    onError={setActionError}
                  />
                  <div className="flex flex-wrap items-center gap-3 text-sm text-[var(--ns-muted)]">
                    <Badge variant="secondary" className="rounded-sm">
                      Next in <Countdown at={np.advanceAt} />
                    </Badge>
                    <span>
                      {store.runtime.bingeRemaining > 0
                        ? `${store.runtime.bingeRemaining} more before a new show`
                        : "A new show is next"}
                    </span>
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-3 py-6">
                <p className="ns-kicker">Waiting</p>
                <h2 className="font-display text-4xl leading-none text-[var(--ns-ink)] md:text-5xl">
                  Nothing <span className="ns-mark">queued</span> yet
                </h2>
                <p className="max-w-sm text-[var(--ns-muted)]">
                  {enabledCount > 0
                    ? `${enabledCount} show${enabledCount === 1 ? "" : "s"} ${channel ? `in ${channel.name}` : "on your shelf"}. Hit Start TV mode and one opens fullscreen in mpv.`
                    : channel
                      ? `No show in ${channel.name} is turned on. Edit the channel, turn one of its shows on, or pick Everything.`
                      : store.shows.length > 0
                      ? "Turn on a show on your shelf, then hit Start TV mode. Nightscreen plays a pick fullscreen in mpv and moves on by itself."
                      : "Add a show to your shelf, then hit Start TV mode. Nightscreen plays a pick fullscreen in mpv and moves on by itself."}
                </p>
              </div>
            )}

            <div className="mt-8 flex flex-wrap gap-2">
              {!onAir ? (
                <Button
                  size="lg"
                  disabled={pending || enabledCount === 0}
                  aria-describedby={enabledCount === 0 ? "start-hint" : undefined}
                  onClick={() => runAction("start")}
                >
                  {pending ? <LoaderCircle className="animate-spin motion-reduce:animate-none" /> : <Play />}
                  Start TV mode
                </Button>
              ) : (
                <Button
                  size="lg"
                  variant="secondary"
                  disabled={pending}
                  onClick={() => runAction("stop")}
                >
                  <Square />
                  Stop
                </Button>
              )}
              <Button
                size="lg"
                variant="outline"
                disabled={pending || (!onAir && enabledCount === 0)}
                onClick={() => runAction("next")}
              >
                <SkipForward />
                {onAir ? "Next episode" : "Start with next"}
              </Button>
              <Button
                size="lg"
                variant="outline"
                disabled={pending || (!onAir && enabledCount === 0)}
                onClick={() => runAction("skip-show")}
              >
                <Shuffle />
                {onAir ? "New show" : "Start with a new show"}
              </Button>
              <Button
                size="lg"
                variant="ghost"
                disabled={pending || !np}
                onClick={() => runAction("replay")}
              >
                <RotateCcw />
                Reopen in mpv
              </Button>
            </div>
            {onAir && np ? (
              <div className="mt-3">
                <NotThisOne
                  episodeId={np.episodeId}
                  launchId={np.launchId}
                  isFilm={npShow?.kind === "movie"}
                  disabled={pending}
                  startTransition={startTransition}
                  onStore={setStore}
                  onRefresh={refreshStatus}
                  onError={setActionError}
                />
              </div>
            ) : null}
            {!onAir && enabledCount === 0 ? (
              <p id="start-hint" className="mt-3 text-sm text-[var(--ns-muted)]">
                {channel ? `Turn on a show in ${channel.name}, or pick another channel, to start.` : "Turn on a show to start."}
              </p>
            ) : null}

            {errorText ? (
              <p className="mt-4 break-words text-sm text-[var(--ns-warn)]" role="alert">
                {errorText}
              </p>
            ) : store.runtime.notice ? (
              <p className="mt-4 break-words text-sm text-[var(--ns-muted)]" role="status">
                {store.runtime.notice}
              </p>
            ) : null}

            <div className="mt-6">
              <SleepTimer
                sleep={store.runtime.sleep}
                running={onAir}
                onStore={setStore}
                onError={setActionError}
              />
            </div>

            <PhoneRemote urls={remoteUrls} />
          </div>

          <div className="ns-panel space-y-5 p-5 md:p-6">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <div>
                <h3 className="font-display text-3xl uppercase leading-none text-[var(--ns-ink)]">Shelf</h3>
                <p className="text-sm text-[var(--ns-muted)]">
                  Only shows that are on enter the shuffle.
                </p>
              </div>
              <span className="text-sm text-[var(--ns-muted)]">
                {shelfOnCount} of {store.shows.length} on
              </span>
            </div>

            <ShelfTransfer
              onShows={(shows, channels) =>
                setStore((prev) => ({ ...prev, shows, ...(channels ? { channels } : {}) }))
              }
            />

            <div className="space-y-2">
              <Label htmlFor="search">Add a show or film</Label>
              <Input
                id="search"
                ref={searchInput}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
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
              {searchActive && results.length > 0 && (
                <ul className="ns-results max-h-56 overflow-auto">
                  {results.map((hit) => {
                    const imdbId = hit.imdb_id || hit.id
                    const already = store.shows.some((s) => s.imdbId === imdbId)
                    return (
                      <li key={hit.id}>
                        <button
                          type="button"
                          disabled={already || pending}
                          onClick={() => void addShow(imdbId)}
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
                          <span className="text-xs text-[var(--ns-hot)]">
                            {already ? "Added" : "Add"}
                          </span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>

            <div className="space-y-2">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <p className="text-sm font-medium leading-none">Top anime worldwide</p>
                <span className="text-xs text-[var(--ns-muted)]">AniList · popular</span>
              </div>
              {topLoading && (
                <p className="text-xs text-[var(--ns-muted)]" role="status">
                  Loading rankings…
                </p>
              )}
              {!topLoading && topError ? (
                <div className="flex flex-wrap items-center gap-3" role="status">
                  <p className="text-xs text-[var(--ns-warn)]">{topError}</p>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setTopLoading(true)
                      setTopError(null)
                      setTopAttempt((n) => n + 1)
                    }}
                  >
                    <RotateCcw /> Try again
                  </Button>
                </div>
              ) : null}
              {!topLoading && topAnime.length > 0 && (
                <ul className="ns-results max-h-72 overflow-auto">
                  {topAnime.map((hit, idx) => {
                    const already = store.shows.some((s) => s.imdbId === hit.imdbId)
                    return (
                      <li key={hit.anilistId}>
                        <button
                          type="button"
                          disabled={already || pending}
                          onClick={() => void addShow(hit.imdbId)}
                          className="ns-result-row"
                        >
                          <span className="w-6 shrink-0 text-xs text-[var(--ns-muted)]">
                            {idx + 1}
                          </span>
                          <span className="relative size-9 shrink-0 overflow-hidden bg-[var(--ns-panel-2)]">
                            <PosterArt src={hit.poster} name={hit.name} sizes="36px" textClass="text-sm" />
                          </span>
                          <span className="min-w-0 flex-1 truncate text-left">
                            {hit.name}
                            <span className="text-[var(--ns-muted)]">
                              {hit.year ? ` · ${hit.year}` : ""}
                              {hit.score != null ? ` · ${hit.score}` : ""}
                            </span>
                          </span>
                          <span className="text-xs text-[var(--ns-hot)]">
                            {already ? "Added" : "Add"}
                          </span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>

            <Separator />

            {store.shows.length === 0 ? (
              <p className="text-sm text-[var(--ns-muted)]">
                Your shelf is empty. Search above or pick from Top anime.
              </p>
            ) : (
              <ul className="space-y-3">
                {store.shows.map((show) => {
                  const favorite = show.weight > 1
                  const settingsOpen = settingsFor === show.id
                  const settingsId = `show-settings-${show.id}`
                  const tags = channelsForShow(store.channels, show)
                  return (
                    <li key={show.id} className="ns-show-row flex-wrap">
                      <div className="relative size-14 shrink-0 overflow-hidden bg-[var(--ns-panel-2)]">
                        <PosterArt src={show.poster} name={show.name} sizes="56px" textClass="text-xl" />
                      </div>
                      <div className="min-w-[8rem] flex-1" title={`IMDb ${show.imdbId}`}>
                        <p className="line-clamp-2 break-words font-medium text-[var(--ns-ink)]">{show.name}</p>
                        <p className="text-xs text-[var(--ns-muted)]">
                          {show.kind === "movie"
                            ? "Film"
                            : `${show.episodeCount} episode${show.episodeCount === 1 ? "" : "s"}`}
                          {favorite ? " · favorite" : ""}
                          {describeShowSettings(show)}
                        </p>
                        {tags.length > 0 ? (
                          <ul className="mt-1 flex flex-wrap gap-1" aria-label="Channels">
                            {tags.map((tag) => (
                              <li
                                key={tag.id}
                                className={`ns-tag ${tag.id === channel?.id ? "ns-tag-hot" : ""}`}
                                title={tag.name}
                              >
                                {tag.name}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                      </div>
                      <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-3">
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-expanded={settingsOpen}
                          aria-controls={settingsOpen ? settingsId : undefined}
                          aria-label={`Settings for ${show.name}`}
                          title="Seasons, order, episodes in a row"
                          onClick={() => setSettingsFor(settingsOpen ? null : show.id)}
                        >
                          <SlidersHorizontal className={settingsOpen ? "text-[var(--ns-hot)]" : undefined} />
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-pressed={favorite}
                          aria-label={`Favorite ${show.name}`}
                          title={favorite ? "Favorite: plays about 3× as often" : "Play more often"}
                          onClick={() => {
                            void patchShow(show.id, { weight: favorite ? 1 : 3 }).catch(reportError)
                          }}
                        >
                          <Star
                            className={
                              favorite
                                ? "fill-[var(--ns-amber)] text-[var(--ns-amber)]"
                                : "text-[var(--ns-muted)]"
                            }
                          />
                        </Button>
                        <Switch
                          checked={show.enabled}
                          onCheckedChange={(enabled) => {
                            void patchShow(show.id, { enabled }).catch(reportError)
                          }}
                          aria-label={`Play ${show.name}`}
                        />
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={`Remove ${show.name}`}
                          onClick={() => {
                            void removeShow(show.id).catch(reportError)
                          }}
                        >
                          <Trash2 />
                        </Button>
                      </div>
                      {settingsOpen ? (
                        <ShowSettings
                          id={settingsId}
                          show={show}
                          policy={store.policy}
                          onPatch={(patch) => patchShow(show.id, patch)}
                          onError={reportError}
                        />
                      ) : null}
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </section>

        {/* Below lg the aside dissolves into the grid so Setup can come first. */}
        <aside className="contents lg:block lg:space-y-6">
          <SystemCheck onReport={onSetupReport} className="order-first lg:order-none" />

          <div className="ns-panel space-y-5 p-5 md:p-6">
            <div>
              <h3 className="font-display text-3xl uppercase leading-none text-[var(--ns-ink)]">Behavior</h3>
              <p className="text-sm text-[var(--ns-muted)]">
                How Nightscreen picks episodes and moves between shows. The next
                show loads while you watch, so hops stay quick.
              </p>
            </div>

            <PolicyField
              label="Episodes before hopping shows"
              value={store.policy.bingeCount}
              min={1}
              max={12}
              onSave={(bingeCount) => {
                void savePolicy({ bingeCount }).catch(reportError)
              }}
            />

            <PolicyField
              label="Extra minutes before moving on"
              value={store.policy.advanceBufferMinutes}
              min={0}
              max={30}
              onSave={(advanceBufferMinutes) => {
                void savePolicy({ advanceBufferMinutes }).catch(reportError)
              }}
            />

            <div className="space-y-2">
              <Label htmlFor="mode">Episode picking</Label>
              <select
                id="mode"
                className="ns-select"
                value={store.policy.mode}
                onChange={(e) => {
                  void savePolicy({
                    mode: e.target.value as PlaybackPolicy["mode"],
                  }).catch(reportError)
                }}
              >
                <option value="continue-then-hop">
                  Continue each show, then hop
                </option>
                <option value="random-episode">Fully random episodes</option>
              </select>
            </div>

            <div className="space-y-2">
              <Label htmlFor="audio">Audio</Label>
              <select
                id="audio"
                className="ns-select"
                value={store.policy.audioPreference}
                onChange={(e) => {
                  void savePolicy({
                    audioPreference: e.target.value as PlaybackPolicy["audioPreference"],
                  }).catch(reportError)
                }}
              >
                <option value="original">Original language</option>
                <option value="dub">English dub when there is one</option>
              </select>
            </div>

            <div className="space-y-2">
              <Label htmlFor="original-audio">Original audio language</Label>
              <Input
                id="original-audio"
                key={store.policy.originalAudio}
                defaultValue={store.policy.originalAudio}
                placeholder="Each file's default, or e.g. jpn,ja"
                onBlur={(e) => {
                  const originalAudio = e.target.value
                  if (originalAudio === store.policy.originalAudio) return
                  void savePolicy({ originalAudio }).catch(reportError)
                }}
              />
            </div>

            <ToggleRow
              id="subtitles"
              label="Show subtitles"
              checked={store.policy.subtitles}
              onChange={(subtitles) => {
                void savePolicy({ subtitles }).catch(reportError)
              }}
            />

            <div className="space-y-2">
              <Label htmlFor="sub-langs">Subtitle languages, in order</Label>
              <Input
                id="sub-langs"
                key={store.policy.subtitleLanguages}
                defaultValue={store.policy.subtitleLanguages}
                placeholder="eng,en"
                aria-describedby="sub-langs-hint"
                onBlur={(e) => {
                  const subtitleLanguages = e.target.value
                  if (subtitleLanguages === store.policy.subtitleLanguages) return
                  void savePolicy({ subtitleLanguages }).catch(reportError)
                }}
              />
              <p id="sub-langs-hint" className="text-xs text-[var(--ns-muted)]">
                Language codes such as eng, spa, por, fre or ger. Applies from the next episode.
              </p>
            </div>

            <ToggleRow
              id="up-next"
              label="Show “Up next” in mpv near the end"
              checked={store.policy.upNext}
              onChange={(upNext) => {
                void savePolicy({ upNext }).catch(reportError)
              }}
            />
            <div className="space-y-2">
              <Label htmlFor="skip-intros">Skip openings and endings</Label>
              <select
                id="skip-intros"
                className="ns-select"
                aria-describedby="skip-intros-hint"
                value={store.policy.skipIntros ?? "button"}
                onChange={(e) => {
                  void savePolicy({
                    skipIntros: e.target.value as NonNullable<PlaybackPolicy["skipIntros"]>,
                  }).catch(reportError)
                }}
              >
                <option value="off">Off</option>
                <option value="button">Show a skip prompt</option>
                <option value="auto">Skip automatically</option>
              </select>
              <p id="skip-intros-hint" className="text-xs text-[var(--ns-muted)]">
                Uses AniSkip&apos;s community timestamps; auto can be wrong for some releases.
              </p>
            </div>
            <div className="space-y-1">
              <ToggleRow
                id="discord-presence"
                label="Show what's playing on Discord"
                checked={!!store.policy.discordPresence}
                onChange={(discordPresence) => {
                  void savePolicy({ discordPresence }).catch(reportError)
                }}
              />
              <p className="text-xs text-[var(--ns-muted)]">
                Needs NIGHTSCREEN_DISCORD_CLIENT_ID; see README.
              </p>
            </div>
            <ToggleRow
              id="skip-specials"
              label="Skip specials (season 0)"
              checked={store.policy.skipSpecials}
              onChange={(skipSpecials) => {
                void savePolicy({ skipSpecials }).catch(reportError)
              }}
            />
            <div className="space-y-1">
              <ToggleRow
                id="skip-filler"
                label="Skip filler episodes"
                checked={!!store.policy.skipFiller}
                onChange={(skipFiller) => {
                  void savePolicy({ skipFiller }).catch(reportError)
                }}
              />
              <ToggleRow
                id="skip-recaps"
                label="Skip recap episodes"
                checked={!!store.policy.skipRecaps}
                onChange={(skipRecaps) => {
                  void savePolicy({ skipRecaps }).catch(reportError)
                }}
              />
              <p className="text-xs text-[var(--ns-muted)]">
                Uses MyAnimeList&apos;s episode list through Jikan. Unknown episodes still play.
              </p>
            </div>
            <ToggleRow
              id="stay-awake"
              label="Keep computer awake"
              checked={store.policy.stayAwake}
              onChange={(stayAwake) => {
                void savePolicy({ stayAwake }).catch(reportError)
              }}
            />

            <div className="space-y-3 border-t-2 border-dashed border-[var(--ns-line)] pt-4">
              <p className="ns-kicker text-[var(--ns-muted)]">Developer</p>
              <ToggleRow
                id="mock-launch"
                label="Mock launches (no Stremio)"
                checked={mock}
                onChange={(mockLaunch) => {
                  void savePolicy({ mockLaunch }).catch(reportError)
                }}
              />
              <p className="text-xs text-[var(--ns-muted)]">
                Mock launches log each pick instead of opening it. From a terminal:{" "}
                <code className="font-mono text-[var(--ns-ink)]">anime</code> or{" "}
                <code className="font-mono text-[var(--ns-ink)]">anime --setup</code>.
              </p>
            </div>
          </div>

          <StreamSources />

          <div className="ns-panel space-y-4 p-5 md:p-6">
            <h3 className="font-display text-3xl uppercase leading-none text-[var(--ns-ink)]">Recent</h3>
            {store.runtime.recentLaunches.length === 0 ? (
              <p className="text-sm text-[var(--ns-muted)]">Nothing has played yet.</p>
            ) : (
              <ul className="space-y-3">
                {store.runtime.recentLaunches.slice(0, 8).map((entry, idx) => (
                  <li key={`${entry.at}-${idx}`} className="min-w-0 text-sm">
                    <p className="break-words text-[var(--ns-ink)]">
                      {entry.showName}
                      <span className="text-[var(--ns-muted)]">
                        {" "}
                        · {entry.episodeLabel}
                      </span>
                    </p>
                    <p
                      className={`break-words text-xs [overflow-wrap:anywhere] ${
                        entry.ok ? "text-[var(--ns-muted)]" : "text-[var(--ns-warn)]"
                      }`}
                      suppressHydrationWarning
                    >
                      {entry.mock ? "Mock · " : ""}
                      {entry.ok
                        ? `Played ${formatTime(entry.at)}${entry.detail ? ` · ${entry.detail}` : ""}`
                        : `Failed: ${entry.detail || "unknown error"}`}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </aside>
      </main>
    </div>
  )
}

/** Time left until `at`, ticking each second. Renders "—" until mounted. */
function Countdown({ at }: { at: string }) {
  const [now, setNow] = useState<number | null>(null)
  usePoll(() => setNow(Date.now()), 1000)
  if (now == null) return <>—</>
  return <span className="tabular-nums">{formatDuration(Math.max(0, Date.parse(at) - now))}</span>
}

/** Where to point a phone, with a copy button for each address. */
function PhoneRemote({ urls }: { urls: string[] }) {
  const [copied, setCopied] = useState<string | null>(null)

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url)
    } catch {
      // Not a secure context (plain http on the LAN): fall back to a selection.
      const area = document.createElement("textarea")
      area.value = url
      area.setAttribute("readonly", "")
      area.style.position = "fixed"
      area.style.opacity = "0"
      document.body.appendChild(area)
      area.select()
      document.execCommand("copy")
      area.remove()
    }
    setCopied(url)
    setTimeout(() => setCopied((c) => (c === url ? null : c)), 2000)
  }

  return (
    <div className="mt-6 space-y-2 border-t-2 border-dashed border-[var(--ns-line)] pt-5 text-sm text-[var(--ns-muted)]">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Smartphone className="size-4" aria-hidden />
        <Link href="/remote" className="py-1 text-[var(--ns-ink)] underline underline-offset-4 hover:text-[var(--ns-hot)]">
          Phone remote
        </Link>
        {urls.length > 0 ? (
          <span>On a phone on the same Wi-Fi, open:</span>
        ) : (
          <span>No network address found. Connect this computer to Wi-Fi to use a phone.</span>
        )}
      </div>
      {urls.length > 0 ? (
        <ul className="space-y-1.5">
          {urls.map((url) => (
            <li key={url} className="flex min-w-0 items-center gap-2">
              <code className="min-w-0 break-all font-mono text-[var(--ns-ink)]">{url}</code>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={copied === url ? `Copied ${url}` : `Copy ${url}`}
                title="Copy"
                onClick={() => void copy(url)}
              >
                {copied === url ? <Check className="text-[var(--ns-hot)]" /> : <Copy />}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <p className="sr-only" aria-live="polite">
        {copied ? "Copied" : ""}
      </p>
    </div>
  )
}

/** A number setting that saves on blur or Enter, never on each keystroke. */
function PolicyField(props: {
  label: string
  value: number
  onSave: (value: number) => void
  min: number
  max: number
}) {
  const id = useId()
  const hintId = `${id}-hint`
  // null while not editing, so outside changes show straight away.
  const [draft, setDraft] = useState<string | null>(null)
  const [invalid, setInvalid] = useState(false)

  function commit() {
    if (draft == null) return
    const value = Number(draft)
    const ok =
      draft.trim() !== "" &&
      Number.isInteger(value) &&
      value >= props.min &&
      value <= props.max
    setDraft(null)
    setInvalid(!ok && draft.trim() !== "")
    if (ok && value !== props.value) props.onSave(value)
  }

  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{props.label}</Label>
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        value={draft ?? String(props.value)}
        min={props.min}
        max={props.max}
        aria-describedby={hintId}
        aria-invalid={invalid || undefined}
        onChange={(e) => {
          setDraft(e.target.value)
          setInvalid(false)
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit()
          if (e.key === "Escape") {
            setDraft(null)
            setInvalid(false)
          }
        }}
      />
      <p id={hintId} className={`text-xs ${invalid ? "text-[var(--ns-warn)]" : "text-[var(--ns-muted)]"}`}>
        {invalid
          ? `Use a whole number from ${props.min} to ${props.max}. Kept ${props.value}.`
          : `${props.min} to ${props.max}.`}
      </p>
    </div>
  )
}

/** A short note on a shelf row when the show has its own settings. */
function describeShowSettings(show: AllowlistedShow): string {
  if (show.kind === "movie") return ""
  const parts: string[] = []
  if (show.seasons?.length) parts.push(`seasons ${show.seasons.join(", ")}`)
  else if (show.fromSeason !== undefined || show.toSeason !== undefined) {
    const { fromSeason: from, toSeason: to } = show
    // With no first season, season 0 (specials) plays too: "up to", not "1-".
    if (from === undefined) parts.push(`seasons up to ${to}`)
    else parts.push(to === undefined ? `seasons ${from}+` : from === to ? `season ${from}` : `seasons ${from}-${to}`)
  }
  if (show.order) parts.push(show.order === "inOrder" ? "in order" : "random")
  if (show.bingeCount) parts.push(`${show.bingeCount} in a row`)
  if (show.excludedEpisodes?.length) parts.push(`${show.excludedEpisodes.length} never`)
  return parts.length > 0 ? ` · ${parts.join(" · ")}` : ""
}

function formatDuration(ms: number) {
  const totalSec = Math.ceil(ms / 1000)
  const m = Math.floor(totalSec / 60)
  const s = totalSec % 60
  return `${m}:${String(s).padStart(2, "0")}`
}

function formatTime(iso: string) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ""
  return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
}
