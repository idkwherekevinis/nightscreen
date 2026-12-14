"use client"

import { useEffect, useState, useTransition } from "react"
import Image from "next/image"
import Link from "next/link"
import {
  LoaderCircle,
  Radio,
  SkipForward,
  Square,
  Play,
  Trash2,
  Shuffle,
  RotateCcw,
  Smartphone,
  Star,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Badge } from "@/components/ui/badge"
import { Separator } from "@/components/ui/separator"
import { StreamSources } from "@/components/stream-sources"
import { ShelfTransfer } from "@/components/shelf-transfer"
import { PlayerBar } from "@/components/player-bar"
import { SleepTimer } from "@/components/sleep-timer"
import { SystemCheck } from "@/components/system-check"
import { ToggleRow } from "@/components/toggle-row"
import { goToUnlockIfLocked } from "@/lib/locked"
import type {
  AllowlistedShow,
  AppStore,
  PlaybackPolicy,
} from "@/lib/types"

type SearchHit = {
  id: string
  imdb_id?: string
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

async function fetchStatus(): Promise<AppStore> {
  const res = await fetch("/api/status", { cache: "no-store" })
  if (goToUnlockIfLocked(res)) throw new Error("Enter the PIN")
  if (!res.ok) throw new Error("Failed to load status")
  return res.json()
}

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
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [topAnime, setTopAnime] = useState<TopAnimeHit[]>([])
  const [topLoading, setTopLoading] = useState(true)
  const [topError, setTopError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()
  const searchActive = query.trim().length >= 2
  // null until mount — avoids SSR/client Date.now() hydration mismatch on "Next in"
  const [now, setNow] = useState<number | null>(null)

  useEffect(() => {
    const tick = () => setNow(Date.now())
    const first = setTimeout(tick, 0)
    const id = setInterval(tick, 1000)
    return () => {
      clearTimeout(first)
      clearInterval(id)
    }
  }, [])

  useEffect(() => {
    const id = setInterval(() => {
      void fetchStatus()
        .then(setStore)
        .catch(() => undefined)
    }, 4000)
    return () => clearInterval(id)
  }, [])

  useEffect(() => {
    // topLoading starts true, so there's nothing to set before the fetch.
    let cancelled = false
    void fetch("/api/top-anime?limit=40")
      .then(async (res) => {
        const data = await res.json()
        if (!res.ok) throw new Error(data.error || "Failed to load top anime")
        if (!cancelled) {
          setTopAnime(data.results ?? [])
          setTopError(null)
        }
      })
      .catch((err: Error) => {
        if (!cancelled) {
          setTopAnime([])
          setTopError(err.message)
        }
      })
      .finally(() => {
        if (!cancelled) setTopLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    // Short queries just hide the results (see searchActive below).
    if (query.trim().length < 2) return
    const handle = setTimeout(() => {
      setSearching(true)
      void fetch(`/api/search?q=${encodeURIComponent(query.trim())}`)
        .then(async (res) => {
          const data = await res.json()
          if (!res.ok) throw new Error(data.error || "Search failed")
          setResults(data.results ?? [])
          setSearchError(null)
        })
        .catch((err: Error) => {
          setResults([])
          setSearchError(err.message)
        })
        .finally(() => setSearching(false))
    }, 280)
    return () => clearTimeout(handle)
  }, [query])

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
      } catch (err) {
        setActionError(err instanceof Error ? err.message : "Could not add show")
      }
    })
  }

  async function patchShow(id: string, patch: Partial<AllowlistedShow>) {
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

  const np = store.runtime.nowPlaying
  const remainingMs =
    np && now != null ? Math.max(0, new Date(np.advanceAt).getTime() - now) : null
  const remainingLabel = remainingMs == null ? "—" : formatDuration(remainingMs)
  const onAir = store.runtime.running

  return (
    <div className="relative min-h-full overflow-hidden">
      <div className="pointer-events-none absolute inset-0 ns-atmosphere" aria-hidden />
      <div className="pointer-events-none absolute inset-0 ns-grain" aria-hidden />

      <header className="relative z-10 mx-auto flex w-full max-w-6xl items-end justify-between gap-6 px-6 pb-2 pt-10 md:px-10 md:pt-14">
        <div className="space-y-3">
          <p className="ns-kicker animate-in fade-in duration-700">Anime TV · in the background</p>
          <h1 className="font-display text-5xl leading-none tracking-tight text-[var(--ns-ink)] md:text-7xl">
            Nightscreen
          </h1>
          <p className="max-w-md text-sm text-[var(--ns-muted)] md:text-base">
            Pick your shows once. Nightscreen plays them one after another in
            mpv, hops between them, and keeps going while you get on with your day.
          </p>
        </div>
        <div
          className={`ns-signal shrink-0 ${onAir ? "ns-signal-live" : ""}`}
          aria-live="polite"
        >
          <Radio className="size-4" />
          {onAir ? "On air" : "Standby"}
        </div>
      </header>

      <main className="relative z-10 mx-auto grid w-full max-w-6xl gap-10 px-6 py-8 md:grid-cols-[1.15fr_0.85fr] md:px-10 md:py-12">
        <section className="space-y-6">
          <div className="ns-stage animate-in fade-in slide-in-from-bottom-2 duration-700">
            {np ? (
              <div className="flex flex-col gap-5 sm:flex-row sm:items-stretch">
                <div className="relative aspect-[2/3] w-full max-w-[160px] overflow-hidden rounded-sm bg-[var(--ns-panel)] shadow-[0_20px_60px_rgba(0,0,0,0.35)]">
                  {np.poster ? (
                    <Image
                      src={np.poster}
                      alt=""
                      fill
                      className="object-cover"
                      sizes="160px"
                      unoptimized
                      priority
                    />
                  ) : (
                    <div className="flex h-full items-center justify-center text-xs text-[var(--ns-muted)]">
                      No art
                    </div>
                  )}
                </div>
                <div className="flex min-w-0 flex-1 flex-col justify-between gap-4">
                  <div>
                    <p className="text-xs uppercase tracking-[0.22em] text-[var(--ns-mint)]">
                      Now playing
                    </p>
                    <h2 className="mt-2 font-display text-3xl leading-tight text-[var(--ns-ink)] md:text-4xl">
                      {np.showName}
                    </h2>
                    <p className="mt-2 text-[var(--ns-muted)]">
                      S{np.season}E{np.episode} · {np.episodeName}
                    </p>
                  </div>
                  <PlayerBar active={onAir} onError={setActionError} />
                  <div className="flex flex-wrap items-center gap-3 text-sm text-[var(--ns-muted)]">
                    <Badge variant="secondary" className="rounded-sm">
                      Next in {remainingLabel}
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
                <p className="text-xs uppercase tracking-[0.22em] text-[var(--ns-mint)]">
                  Waiting
                </p>
                <h2 className="font-display text-3xl text-[var(--ns-ink)] md:text-4xl">
                  Nothing queued yet
                </h2>
                <p className="max-w-sm text-[var(--ns-muted)]">
                  Add anime to your shelf, then hit Start. Nightscreen plays a
                  pick fullscreen in mpv and moves on by itself.
                </p>
              </div>
            )}

            <div className="mt-8 flex flex-wrap gap-2">
              {!onAir ? (
                <Button
                  size="lg"
                  className="ns-cta"
                  disabled={pending || store.shows.filter((s) => s.enabled).length === 0}
                  onClick={() => runAction("start")}
                >
                  {pending ? <LoaderCircle className="animate-spin" /> : <Play />}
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
                disabled={pending}
                onClick={() => runAction("next")}
              >
                <SkipForward />
                Next episode
              </Button>
              <Button
                size="lg"
                variant="outline"
                disabled={pending}
                onClick={() => runAction("skip-show")}
              >
                <Shuffle />
                New show
              </Button>
              <Button
                size="lg"
                variant="ghost"
                disabled={pending || !np}
                onClick={() => runAction("replay")}
              >
                <RotateCcw />
                Re-open
              </Button>
            </div>

            {(actionError || store.runtime.lastError) && (
              <p className="mt-4 text-sm text-[var(--ns-warn)]" role="alert">
                {actionError || store.runtime.lastError}
              </p>
            )}
            {!actionError && !store.runtime.lastError && store.runtime.notice && (
              <p className="mt-4 text-sm text-[var(--ns-muted)]">{store.runtime.notice}</p>
            )}

            <div className="mt-6">
              <SleepTimer
                sleep={store.runtime.sleep}
                running={onAir}
                onStore={setStore}
                onError={setActionError}
              />
            </div>

            <div className="mt-6 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-[var(--ns-muted)]">
              <Smartphone className="size-4" />
              <Link href="/remote" className="text-[var(--ns-ink)] underline-offset-4 hover:underline">
                Phone remote
              </Link>
              {remoteUrls.length > 0 && (
                <span>
                  On your phone, open{" "}
                  <span className="font-mono text-[var(--ns-ink)]">{remoteUrls[0]}</span>
                </span>
              )}
            </div>
          </div>

          <div className="ns-panel space-y-5 p-5 md:p-6">
            <div className="flex items-baseline justify-between gap-4">
              <div>
                <h3 className="font-display text-2xl text-[var(--ns-ink)]">Shelf</h3>
                <p className="text-sm text-[var(--ns-muted)]">
                  Only enabled titles enter the shuffle.
                </p>
              </div>
              <span className="text-sm text-[var(--ns-muted)]">
                {store.shows.filter((s) => s.enabled).length}/{store.shows.length} live
              </span>
            </div>

            <ShelfTransfer onShows={(shows) => setStore((prev) => ({ ...prev, shows }))} />

            <div className="space-y-2">
              <Label htmlFor="search">Search Cinemeta / IMDb</Label>
              <Input
                id="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search anime title…"
                autoComplete="off"
              />
              {searching && (
                <p className="text-xs text-[var(--ns-muted)]">Searching…</p>
              )}
              {searchActive && searchError && (
                <p className="text-xs text-[var(--ns-warn)]">{searchError}</p>
              )}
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
                            {hit.releaseInfo ? (
                              <span className="text-[var(--ns-muted)]">
                                {" "}
                                · {hit.releaseInfo}
                              </span>
                            ) : null}
                          </span>
                          <span className="text-xs text-[var(--ns-mint)]">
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
              <div className="flex items-baseline justify-between gap-3">
                <Label>Top anime worldwide</Label>
                <span className="text-xs text-[var(--ns-muted)]">AniList · popular</span>
              </div>
              {topLoading && (
                <p className="text-xs text-[var(--ns-muted)]">Loading rankings…</p>
              )}
              {topError && (
                <p className="text-xs text-[var(--ns-warn)]">{topError}</p>
              )}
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
                          {hit.poster ? (
                            <span className="relative size-9 shrink-0 overflow-hidden rounded-sm bg-[var(--ns-panel-2)]">
                              <Image
                                src={hit.poster}
                                alt=""
                                fill
                                className="object-cover"
                                sizes="36px"
                                unoptimized
                              />
                            </span>
                          ) : null}
                          <span className="min-w-0 flex-1 truncate text-left">
                            {hit.name}
                            <span className="text-[var(--ns-muted)]">
                              {hit.year ? ` · ${hit.year}` : ""}
                              {hit.score != null ? ` · ${hit.score}` : ""}
                            </span>
                          </span>
                          <span className="text-xs text-[var(--ns-mint)]">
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
                Your shelf is empty. Search for something you already have in
                Stremio — we only need the Cinemeta/IMDb id to deep-link it.
              </p>
            ) : (
              <ul className="space-y-3">
                {store.shows.map((show) => (
                  <li key={show.id} className="ns-show-row">
                    <div className="relative size-14 shrink-0 overflow-hidden rounded-sm bg-[var(--ns-panel-2)]">
                      {show.poster ? (
                        <Image
                          src={show.poster}
                          alt=""
                          fill
                          className="object-cover"
                          sizes="56px"
                          unoptimized
                        />
                      ) : null}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium text-[var(--ns-ink)]">
                        {show.name}
                      </p>
                      <p className="text-xs text-[var(--ns-muted)]">
                        {show.episodeCount} eps · {show.imdbId}
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-pressed={show.weight > 1}
                        aria-label={
                          show.weight > 1
                            ? `${show.name} is a favorite; plays more often`
                            : `Play ${show.name} more often`
                        }
                        title={show.weight > 1 ? "Favorite: plays about 3× as often" : "Play more often"}
                        onClick={() => {
                          void patchShow(show.id, { weight: show.weight > 1 ? 1 : 3 }).catch(
                            (err: Error) => setActionError(err.message),
                          )
                        }}
                      >
                        <Star
                          className={
                            show.weight > 1
                              ? "fill-[var(--ns-amber)] text-[var(--ns-amber)]"
                              : "text-[var(--ns-muted)]"
                          }
                        />
                      </Button>
                      <Switch
                        checked={show.enabled}
                        onCheckedChange={(enabled) => {
                          void patchShow(show.id, { enabled }).catch((err: Error) =>
                            setActionError(err.message),
                          )
                        }}
                        aria-label={`Enable ${show.name}`}
                      />
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`Remove ${show.name}`}
                        onClick={() => {
                          void removeShow(show.id).catch((err: Error) =>
                            setActionError(err.message),
                          )
                        }}
                      >
                        <Trash2 />
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        <aside className="space-y-6">
          <SystemCheck />

          <div className="ns-panel space-y-5 p-5 md:p-6">
            <div>
              <h3 className="font-display text-2xl text-[var(--ns-ink)]">Behavior</h3>
              <p className="text-sm text-[var(--ns-muted)]">
                How Nightscreen picks episodes and moves between shows.
              </p>
            </div>

            <PolicyField
              label="Episodes before hopping shows"
              value={String(store.policy.bingeCount)}
              onChange={(value) => {
                const bingeCount = Number(value)
                if (!Number.isFinite(bingeCount)) return
                void savePolicy({ bingeCount }).catch((err: Error) =>
                  setActionError(err.message),
                )
              }}
              type="number"
              min={1}
              max={12}
            />

            <PolicyField
              label="Advance buffer (minutes after runtime)"
              value={String(store.policy.advanceBufferMinutes)}
              onChange={(value) => {
                const advanceBufferMinutes = Number(value)
                if (!Number.isFinite(advanceBufferMinutes)) return
                void savePolicy({ advanceBufferMinutes }).catch((err: Error) =>
                  setActionError(err.message),
                )
              }}
              type="number"
              min={0}
              max={30}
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
                  }).catch((err: Error) => setActionError(err.message))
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
                  }).catch((err: Error) => setActionError(err.message))
                }}
              >
                <option value="original">Japanese, with subtitles</option>
                <option value="dub">English dub when there is one</option>
              </select>
            </div>

            <ToggleRow
              id="subtitles"
              label="Show subtitles"
              checked={store.policy.subtitles}
              onChange={(subtitles) => {
                void savePolicy({ subtitles }).catch((err: Error) =>
                  setActionError(err.message),
                )
              }}
            />

            <div className="space-y-2">
              <Label htmlFor="sub-langs">Subtitle languages, in order</Label>
              <Input
                id="sub-langs"
                key={store.policy.subtitleLanguages}
                defaultValue={store.policy.subtitleLanguages}
                placeholder="eng,en"
                onBlur={(e) => {
                  const subtitleLanguages = e.target.value
                  if (subtitleLanguages === store.policy.subtitleLanguages) return
                  void savePolicy({ subtitleLanguages }).catch((err: Error) =>
                    setActionError(err.message),
                  )
                }}
              />
              <p className="text-xs text-[var(--ns-muted)]">
                Language codes such as eng, spa, por, fre or ger. Applies from the next episode.
              </p>
            </div>

            <ToggleRow
              id="skip-specials"
              label="Skip specials (season 0)"
              checked={store.policy.skipSpecials}
              onChange={(skipSpecials) => {
                void savePolicy({ skipSpecials }).catch((err: Error) =>
                  setActionError(err.message),
                )
              }}
            />
            <ToggleRow
              id="stay-awake"
              label="Keep laptop awake"
              checked={store.policy.stayAwake}
              onChange={(stayAwake) => {
                void savePolicy({ stayAwake }).catch((err: Error) =>
                  setActionError(err.message),
                )
              }}
            />
            <p className="text-sm text-[var(--ns-muted)]">
              Next show is prefetched while you watch so hops stay quick. CLI:{" "}
              <span className="font-mono text-[var(--ns-ink)]">anime</span> /{" "}
              <span className="font-mono text-[var(--ns-ink)]">anime --setup</span>.
            </p>
            <ToggleRow
              id="mock-launch"
              label="Mock launches (no Stremio)"
              checked={store.policy.mockLaunch}
              onChange={(mockLaunch) => {
                void savePolicy({ mockLaunch }).catch((err: Error) =>
                  setActionError(err.message),
                )
              }}
            />
          </div>

          <StreamSources />

          <div className="ns-panel space-y-4 p-5 md:p-6">
            <h3 className="font-display text-2xl text-[var(--ns-ink)]">Recent</h3>
            {store.runtime.recentLaunches.length === 0 ? (
              <p className="text-sm text-[var(--ns-muted)]">No launches yet.</p>
            ) : (
              <ul className="space-y-3">
                {store.runtime.recentLaunches.slice(0, 8).map((entry, idx) => (
                  <li key={`${entry.at}-${idx}`} className="text-sm">
                    <p className="text-[var(--ns-ink)]">
                      {entry.showName}
                      <span className="text-[var(--ns-muted)]">
                        {" "}
                        · {entry.episodeLabel}
                      </span>
                    </p>
                    <p className="text-xs text-[var(--ns-muted)]">
                      {entry.mock ? "mock · " : ""}
                      {entry.ok ? "ok" : "failed"}
                      {entry.detail ? ` · ${entry.detail}` : ""}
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

function PolicyField(props: {
  label: string
  value: string
  onChange: (value: string) => void
  type?: string
  min?: number
  max?: number
}) {
  return (
    <div className="space-y-2">
      <Label>{props.label}</Label>
      <Input
        type={props.type ?? "text"}
        value={props.value}
        min={props.min}
        max={props.max}
        onChange={(e) => props.onChange(e.target.value)}
      />
    </div>
  )
}

function formatDuration(ms: number) {
  const totalSec = Math.ceil(ms / 1000)
  const m = Math.floor(totalSec / 60)
  const s = totalSec % 60
  return `${m}:${String(s).padStart(2, "0")}`
}
