"use client"

import { useCallback, useEffect, useId, useRef, useState, useTransition } from "react"
import dynamic from "next/dynamic"
import Link from "next/link"
import { Check, Copy, Radio, Smartphone, TriangleAlert, WifiOff } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Channels } from "@/components/channels"
import { Discover } from "@/components/discover"
import { Hero } from "@/components/hero"
import { Shelf } from "@/components/shelf"
import { SystemCheck } from "@/components/system-check"
import { ThemeToggle } from "@/components/theme-toggle"
import { ToggleRow } from "@/components/toggle-row"
import { usePoll } from "@/hooks/use-poll"
import { goToUnlockIfLocked } from "@/lib/locked"
import { activeChannel, enabledInChannel } from "@/lib/channels"
import type { HealthReport } from "@/lib/health"
import { enter, useOnChange } from "@/lib/motion"
import type { SettingsPatch } from "@/lib/show-settings"
import type { AllowlistedShow, AppStore, PlaybackPolicy } from "@/lib/types"

// Below the fold: load after the first paint.
const StreamSources = dynamic(
  () => import("@/components/stream-sources").then((m) => m.StreamSources),
  {
    loading: () => (
      <div className="ns-panel p-5 md:p-6" aria-hidden>
        <p className="ns-title">
          Stream sources
        </p>
        <p className="mt-2 text-sm text-[var(--ns-muted)]">Loading sources…</p>
      </div>
    ),
  },
)
const LanAccess = dynamic(() => import("@/components/lan-access").then((m) => m.LanAccess), {
  loading: () => <div className="h-8" aria-hidden />,
})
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
  const [actionError, setActionError] = useState<string | null>(null)
  const [statusFails, setStatusFails] = useState(0)
  const [setupFailures, setSetupFailures] = useState(0)
  const [pending, startTransition] = useTransition()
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

  const options = [null, ...(store.channels ?? [])]
  const channelIndex = Math.max(0, options.findIndex((c) => c?.id === channel?.id))
  const stage = useRef<HTMLDivElement>(null)
  const lastIndex = useRef(channelIndex)
  // Switching channel: the content slides in the direction the list moved.
  useOnChange(channel?.id ?? "", () => {
    const dir = channelIndex >= lastIndex.current ? 1 : -1
    lastIndex.current = channelIndex
    enter(stage.current, { y: dir * 22, duration: 380 })
  })

  return (
    <div className="ns-shell">
      <aside className="ns-side flex flex-col gap-8 px-7 pb-8 pt-10 lg:pt-12">
        <div className="flex items-center gap-3">
          <Logo />
          <span className="ns-wordmark text-[1.6rem]">
            Night<i>screen</i>
          </span>
        </div>
        {store.channels?.length || store.shows.length > 0 ? (
          <Channels store={store} onStore={setStore} onError={setActionError} />
        ) : null}
        <div className="space-y-5 lg:mt-auto">
          <PhoneRemote urls={remoteUrls} />
          <ThemeToggle />
        </div>
      </aside>

      <main className="min-w-0 px-5 pb-16 pt-8 sm:px-8 lg:px-14 lg:pt-12 [&>*+*]:mt-14">
        <p className="sr-only" aria-live="polite">
          {np ? `Now playing ${np.showName}, ${np.label}` : ""}
        </p>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="ns-kicker">Movies and shows, in the background</p>
          <div className={`ns-signal ${onAir ? "ns-signal-live" : ""}`} aria-live="polite">
            <Radio className="size-4" aria-hidden />
            {onAir ? (mock ? "On air · mock" : "On air") : "Standby"}
          </div>
        </div>

        {lostConnection ? (
          <p
            className="!mt-4 flex items-center gap-2 rounded-xl border border-[var(--ns-warn)] bg-[var(--ns-panel)] px-3 py-2 text-sm text-[var(--ns-warn)]"
            role="status"
          >
            <WifiOff className="size-4 shrink-0" aria-hidden />
            Lost connection, retrying…
          </p>
        ) : null}

        {setupFailures > 0 ? (
          <p
            className="!mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-[var(--ns-warn)] bg-[var(--ns-panel)] px-3 py-2 text-sm"
            role="status"
          >
            <TriangleAlert className="size-4 shrink-0 text-[var(--ns-warn)]" aria-hidden />
            <span>
              {setupFailures} thing{setupFailures === 1 ? "" : "s"} need
              {setupFailures === 1 ? "s" : ""} fixing before anything can play.
            </span>
            <a href="#setup" className="font-medium underline underline-offset-2">
              See Setup
            </a>
          </p>
        ) : null}

        <div ref={stage} className="!mt-8 space-y-14">
          <Hero
            store={store}
            channel={channel}
            enabledCount={enabledCount}
            pending={pending}
            startTransition={startTransition}
            onAction={runAction}
            onStore={setStore}
            onRefresh={refreshStatus}
            onError={setActionError}
          />

          {errorText ? (
            <p className="break-words text-center text-sm text-[var(--ns-warn)]" role="alert">
              {errorText}
            </p>
          ) : store.runtime.notice ? (
            <p className="break-words text-center text-sm text-[var(--ns-muted)]" role="status">
              {store.runtime.notice}
            </p>
          ) : null}

          <section aria-labelledby="shelf-heading">
            <div className="flex flex-wrap items-baseline gap-x-3">
              <h2 id="shelf-heading" className="ns-kicker">
                The shelf
              </h2>
              <span className="ns-kicker text-[var(--ns-moss-text)]">
                · {channel ? `${channel.name} · ${enabledCount} on` : `All titles · ${shelfOnCount} of ${store.shows.length} on`}
              </span>
            </div>
            <Shelf store={store} channel={channel} onPatch={patchShow} onRemove={removeShow} onError={reportError} />
          </section>
        </div>

        <section className="mx-auto max-w-3xl">
          <div className="ns-panel space-y-5 p-5 md:p-6">
            <div>
              <h2 className="ns-title">Add to your shelf</h2>
              <p className="text-sm text-[var(--ns-muted)]">Search, or browse by type, genre and sort.</p>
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
                          <span className="text-xs text-[var(--ns-link)]">
                            {already ? "Added" : "Add"}
                          </span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>

            <Discover
              addedImdbIds={new Set(store.shows.map((s) => s.imdbId))}
              disabled={pending}
              onAdd={(imdbId) => void addShow(imdbId)}
            />
          </div>
        </section>

        <div className="grid gap-8 xl:grid-cols-2 [&>*]:min-w-0 [&>*+*]:mt-0">
          <div className="space-y-8">
            <SystemCheck onReport={onSetupReport} />
          <div className="ns-panel space-y-5 p-5 md:p-6">
            <div>
              <h3 className="ns-title">Behavior</h3>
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

            <div className="space-y-3 border-t border-[var(--ns-line)] pt-4">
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
          </div>
          <div className="space-y-8">
            <StreamSources />

          <LanAccess />

          <div className="ns-panel space-y-4 p-5 md:p-6">
            <h3 className="ns-title">Recent</h3>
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
          </div>
        </div>
      </main>
    </div>
  )
}

function Logo() {
  return (
    <svg width="40" height="40" viewBox="0 0 100 100" aria-hidden="true" className="shrink-0">
      <rect x="6" y="10" width="88" height="80" fill="#3f9e6a" stroke="var(--ns-ink)" strokeWidth="4" />
      <circle cx="52" cy="44" r="22" fill="#ff9bb8" />
      <circle cx="62" cy="38" r="19" fill="#3f9e6a" />
      <path d="M18 76 L44 62 L56 72 L82 56" fill="none" stroke="#ffcf3f" strokeWidth="8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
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
    <div className="mt-6 space-y-2 border-t border-[var(--ns-line)] pt-5 text-sm text-[var(--ns-muted)]">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Smartphone className="size-4" aria-hidden />
        <Link href="/remote" className="py-1 text-[var(--ns-ink)] underline underline-offset-4 hover:text-[var(--ns-link)]">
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
                {copied === url ? <Check className="text-[var(--ns-link)]" /> : <Copy />}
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

function formatTime(iso: string) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ""
  return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
}
