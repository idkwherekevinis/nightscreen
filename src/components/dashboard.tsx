"use client"

import { useCallback, useEffect, useRef, useState, useTransition } from "react"
import { ChevronDown, ListVideo, Plus, Radio, Settings, WifiOff } from "lucide-react"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Channels } from "@/components/channels"
import { Discover } from "@/components/discover"
import { Drawer } from "@/components/drawer"
import { Hero } from "@/components/hero"
import { LineupView } from "@/components/lineup-view"
import { LineupUpdateNotice, useLineupReady } from "@/components/lineup-update-notice"
import { HostedStopNightscreen } from "@/components/install-guide"
import { PhoneRemote } from "@/components/phone-remote"
import { SettingsDrawer } from "@/components/settings"
import { Logo } from "@/components/logo"
import { WatchLink } from "@/components/watch/watch-link"
import { useSession } from "@/components/session"
import { Shelf } from "@/components/shelf"
import { ThemeToggle } from "@/components/theme-toggle"
import { useDraft } from "@/hooks/use-draft"
import { usePoll } from "@/hooks/use-poll"
import { useOwnDevice, usePlaybackStatus } from "@/hooks/use-playback-status"
import { SingleTabGate } from "@/hooks/use-single-tab"
import { apiErrorMessage, apiFetch, isConnectionMessage } from "@/lib/api"
import { lineupHoursOf } from "@/lib/lineup-ui"
import type { PlaybackStatus } from "@/lib/local-api-contract"
import { handBackIfAbandoned, takeItBack } from "@/lib/watch/entry"
import { deviceName } from "@/lib/watch/state"
import type { LineupHours, LineupPolicyResponse } from "@/lib/lineup-contract"
import { goToUnlockIfLocked } from "@/lib/locked"
import { activeChannel, channelLabel, enabledInChannel } from "@/lib/channels"
import type { HealthReport } from "@/lib/health"
import { enter, useOnChange } from "@/lib/motion"
import type { SettingsPatch } from "@/lib/show-settings"
import type { AllowlistedShow, AppStore, PlaybackPolicy } from "@/lib/types"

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
  lockTabs = true,
}: {
  initial: AppStore
  remoteUrls?: string[]
  /** False while the hosted site is still on connect or pairing. */
  lockTabs?: boolean
}) {
  return (
    <SingleTabGate enabled={lockTabs}>
      <DashboardView initial={initial} remoteUrls={remoteUrls} />
    </SingleTabGate>
  )
}

function DashboardView({
  initial,
  remoteUrls = [],
}: {
  initial: AppStore
  remoteUrls?: string[]
}) {
  const [store, setStore] = useState(initial)
  const [query, setQuery] = useDraft("search", "")
  const [results, setResults] = useState<SearchHit[]>([])
  const [searchedFor, setSearchedFor] = useState<string | null>(null)
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [statusFails, setStatusFails] = useState(0)
  const [setupFailures, setSetupFailures] = useState(0)
  const [sending, startTransition] = useTransition()
  const session = useSession()
  const lineupReady = useLineupReady(store)
  const [lineupUpdate, setLineupUpdate] = useState<"idle" | "working" | "ok" | "error">("idle")
  const [lineupUpdateLog, setLineupUpdateLog] = useState("")
  const pending = sending || !!session?.paused
  // The hosted site has no browser playback.
  const [playback, setPlayback] = usePlaybackStatus((store as { playback?: PlaybackStatus }).playback, !session)
  const browserHolds = playback?.target === "browser" && store.runtime.running
  const browserDevice = browserHolds ? playback.device : undefined
  const ownDevice = useOwnDevice()
  const heldHere = browserHolds && browserDevice === ownDevice
  // One drawer at a time over the canvas.
  const [drawer, setDrawer] = useState<"settings" | "add" | null>(null)
  const [navOpen, setNavOpen] = useState(false)
  const [lineupOpen, setLineupOpen] = useState(false)
  const navTrigger = useRef<HTMLButtonElement>(null)
  const navPanel = useRef<HTMLDivElement>(null)
  const restoreNavFocus = useRef(false)
  const searchInput = useRef<HTMLInputElement>(null)
  const lastStatusText = useRef<string | null>(null)
  // Behavior as the server last confirmed it, to go back to when a save fails.
  const savedPolicy = useRef(initial.policy as PlaybackPolicy & { lineupHours?: LineupHours })
  const [unsaved, setUnsaved] = useDraft<Partial<PlaybackPolicy>>("policy", {})
  const trimmedQuery = query.trim()
  const searchActive = trimmedQuery.length >= 2

  async function refreshStatus() {
    try {
      const res = await apiFetch("/api/status", { cache: "no-store" })
      if (goToUnlockIfLocked(res)) return
      if (!res.ok) throw new Error("status failed")
      const text = await res.text()
      setStatusFails(0)
      // Most polls change nothing; skip the re-render when they don't.
      if (text === lastStatusText.current) return
      lastStatusText.current = text
      const next = JSON.parse(text) as AppStore
      const hours = (next.policy as { lineupHours?: LineupHours }).lineupHours ?? savedPolicy.current.lineupHours
      if (hours) next.policy = { ...next.policy, lineupHours: hours } as PlaybackPolicy
      savedPolicy.current = next.policy
      setStore(next)
      // A save whose answer got lost may have worked after all.
      setUnsaved((prev) =>
        omit(prev, Object.keys(prev).filter((k) => prev[k as keyof PlaybackPolicy] === next.policy[k as keyof PlaybackPolicy])),
      )
    } catch {
      setStatusFails((n) => n + 1)
    }
  }

  usePoll(refreshStatus, STATUS_POLL_MS, { immediate: false })
  useOnChange(String(session?.epoch), () => {
    lastStatusText.current = null
    void refreshStatus()
  })

  useEffect(() => {
    // Short queries just hide the results (see searchActive below).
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

  const onSetupReport = useCallback((report: HealthReport) => {
    setSetupFailures(report.checks.filter((c) => c.status === "fail").length)
  }, [])

  function runAction(action: string) {
    setActionError(null)
    startTransition(async () => {
      try {
        await handBackIfAbandoned(playback, store.runtime.running, action)
        const res = await apiFetch("/api/tv", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action }),
        })
        const data = await res.json()
        if (!res.ok) throw new Error(apiErrorMessage(data, "Action failed"))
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
        const res = await apiFetch("/api/shows", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ imdbId }),
        })
        const data = await res.json()
        if (!res.ok) throw new Error(apiErrorMessage(data, "Could not add show"))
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
    const res = await apiFetch(`/api/shows/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    })
    const data = await res.json()
    if (!res.ok) throw new Error(apiErrorMessage(data, "Update failed"))
    setStore((prev) => ({ ...prev, shows: data.shows }))
  }

  async function removeShow(id: string) {
    const res = await apiFetch(`/api/shows/${encodeURIComponent(id)}`, {
      method: "DELETE",
    })
    const data = await res.json()
    if (!res.ok) throw new Error(apiErrorMessage(data, "Remove failed"))
    setStore((prev) => ({ ...prev, shows: data.shows }))
    // The show also left its channels: fetch them as the server has them now.
    if (store.channels?.length) void refreshStatus()
  }

  async function savePolicy(patch: Partial<PlaybackPolicy> & { lineupHours?: LineupHours }) {
    // Optimistic UI so toggles feel instant / don't look stuck.
    setStore((prev) => ({ ...prev, policy: { ...prev.policy, ...patch } }))
    try {
      const res = await apiFetch("/api/policy", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(apiErrorMessage(data, "Policy update failed"))
      const nextPolicy = data.policy
        ? {
            ...data.policy,
            ...(patch.lineupHours && (data.policy as { lineupHours?: unknown }).lineupHours == null
              ? { lineupHours: patch.lineupHours }
              : {}),
          }
        : {
            ...savedPolicy.current,
            ...patch,
            lineupHours: (data as LineupPolicyResponse).lineupHours ?? patch.lineupHours ?? lineupHoursOf((savedPolicy.current as { lineupHours?: unknown }).lineupHours),
          }
      savedPolicy.current = nextPolicy
      setStore((prev) => ({ ...prev, policy: nextPolicy }))
      setUnsaved((prev) => omit(prev, Object.keys(patch)))
    } catch (err) {
      if (session) {
        // Show what's really saved again, and keep the attempt next to it.
        const saved = Object.fromEntries(
          Object.keys(patch).map((key) => [key, savedPolicy.current[key as keyof PlaybackPolicy]]),
        )
        setStore((prev) => ({ ...prev, policy: { ...prev.policy, ...saved } }))
        setUnsaved((prev) => ({ ...prev, ...patch }))
      }
      throw err
    }
  }

  const reportError = (err: Error) => setActionError(err.message)

  function reclaim() {
    setActionError(null)
    startTransition(async () => {
      try {
        setPlayback(await takeItBack())
        await refreshStatus()
      } catch (err) {
        setActionError(err instanceof Error ? err.message : "Couldn't take it back")
      }
    })
  }

  // A link from /watch's sidebar can ask for a drawer, once.
  useEffect(() => {
    const url = new URL(window.location.href)
    const panel = url.searchParams.get("panel")
    if (session || (panel !== "settings" && panel !== "remote")) return
    queueMicrotask(() => {
      if (panel === "settings") setDrawer("settings")
      url.searchParams.delete("panel")
      window.history.replaceState(window.history.state, "", url)
    })
  }, [session])

  useEffect(() => {
    if (drawer === "add") searchInput.current?.focus()
  }, [drawer])

  const np = store.runtime.nowPlaying
  const onAir = store.runtime.running
  const mock = store.policy.mockLaunch
  const channel = activeChannel(store)
  const shelfOnCount = store.shows.filter((s) => s.enabled).length
  // What Start can pick from: the shows that are on in the active channel.
  const enabledCount = enabledInChannel(store, channel)
  const lostConnection = statusFails >= FAILS_BEFORE_LOST
  const errorText = (isConnectionMessage(actionError) ? null : actionError) || store.runtime.lastError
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

  function closeNav() {
    restoreNavFocus.current = true
    setNavOpen(false)
  }

  function setLineupView(open: boolean, push = true) {
    setLineupOpen(open)
    document.documentElement.classList.toggle("ns-lineup-open", open)
    if (!push || typeof window === "undefined") return
    const url = new URL(window.location.href)
    if (open) url.searchParams.set("view", "lineup")
    else url.searchParams.delete("view")
    window.history.pushState({ lineup: open }, "", url)
  }

  useEffect(() => {
    const sync = () => setLineupView(new URLSearchParams(window.location.search).get("view") === "lineup", false)
    sync()
    window.addEventListener("popstate", sync)
    return () => {
      window.removeEventListener("popstate", sync)
      document.documentElement.classList.remove("ns-lineup-open")
    }
  }, [])

  useEffect(() => {
    if (navOpen) {
      const first = navPanel.current?.querySelector<HTMLElement>('[role="radio"], button, a')
      first?.focus()
      return
    }
    if (!restoreNavFocus.current) return
    restoreNavFocus.current = false
    navTrigger.current?.focus()
  }, [navOpen])

  useEffect(() => {
    if (!navOpen) return
    const previous = document.body.style.overflow
    document.body.style.overflow = "hidden"
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector("dialog[open]")) {
        e.preventDefault()
        closeNav()
        return
      }
      if (e.key !== "Tab" || !navPanel.current) return
      const nodes = [
        navTrigger.current,
        ...navPanel.current.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ].filter((el): el is HTMLElement => !!el)
      if (nodes.length === 0) return
      const first = nodes[0]
      const last = nodes[nodes.length - 1]
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }
    document.addEventListener("keydown", onKey)
    const wide = window.matchMedia("(min-width: 1024px)")
    function onWide() {
      if (wide.matches) setNavOpen(false)
    }
    wide.addEventListener("change", onWide)
    return () => {
      document.body.style.overflow = previous
      document.removeEventListener("keydown", onKey)
      wide.removeEventListener("change", onWide)
    }
  }, [navOpen])

  return (
    <div className="ns-shell ns-safe">
      {navOpen ? (
        <button type="button" className="ns-side-backdrop" aria-label="Close channels" onClick={closeNav} />
      ) : null}
      <aside className={`ns-side${navOpen ? " ns-side-open" : ""}`}>
        <button
          ref={navTrigger}
          type="button"
          className="ns-side-trigger"
          aria-expanded={navOpen}
          aria-controls="ns-side-panel"
          aria-haspopup="dialog"
          aria-label={`Channels, ${channelLabel(channel)}`}
          onClick={() => (navOpen ? closeNav() : setNavOpen(true))}
        >
          <Logo />
          <span className="ns-side-trigger-name">{channelLabel(channel)}</span>
          <ChevronDown
            aria-hidden
            className={`ns-side-chevron${navOpen ? " ns-side-chevron-open" : ""}`}
            size={16}
          />
        </button>
        <div
          ref={navPanel}
          id="ns-side-panel"
          className="ns-side-panel"
          role={navOpen ? "dialog" : undefined}
          aria-modal={navOpen ? true : undefined}
          aria-label={navOpen ? "Channels" : undefined}
        >
          <div className="ns-side-brand">
            <Logo />
            <span className="ns-wordmark text-[1.6rem]">
              Night<i>screen</i>
            </span>
          </div>
          {store.channels?.length || store.shows.length > 0 ? (
            <Channels
              store={store}
              onStore={setStore}
              onError={setActionError}
              allowReselect={lineupOpen}
              onPicked={(id) => {
                if (lineupOpen && id === (channel?.id ?? null)) setLineupView(false)
                if (navOpen) closeNav()
              }}
            />
          ) : null}
          <button
            type="button"
            className="ns-side-link ns-lineup-nav"
            aria-current={lineupOpen ? "page" : undefined}
            onClick={() => {
              setLineupView(true)
              if (navOpen) closeNav()
            }}
          >
            <ListVideo aria-hidden />
            Lineup
          </button>
          {session || heldHere ? null : <WatchLink className="ns-side-link" />}
          <div className="flex flex-col gap-1 border-t border-[var(--ns-line)] pt-5 lg:mt-auto">
            <PhoneRemote urls={remoteUrls} />
            <button type="button" className="ns-side-link" aria-haspopup="dialog" onClick={() => setDrawer("settings")}>
              <Settings aria-hidden />
              Settings
              {setupFailures > 0 ? (
                <span className="ml-auto text-xs text-[var(--ns-warn)]">Needs setup</span>
              ) : null}
            </button>
            <ThemeToggle className="mt-4" />
          </div>
        </div>
      </aside>

      <main className="min-w-0 px-5 pb-16 pt-8 sm:px-8 lg:px-14 lg:pt-12">
        <p className="sr-only" aria-live="polite">
          {np ? `Now playing ${np.showName}, ${np.label}` : ""}
        </p>

        <div className="flex min-h-8 flex-wrap items-center justify-between gap-3">
          <p className="ns-kicker">Movies and shows, in the background</p>
          <div className="flex items-center gap-3">
            {session ? (
              <span className="font-mono text-xs text-[var(--ns-muted)]">{session.address}</span>
            ) : null}
            {browserHolds ? (
              <div className="ns-signal" aria-live="polite">
                Watching on {deviceName(browserDevice)}
              </div>
            ) : onAir ? (
              <div className="ns-signal ns-signal-live" aria-live="polite">
                <Radio className="size-4" aria-hidden />
                {mock ? "Mock" : "On air"}
              </div>
            ) : null}
          </div>
        </div>

        {session ? (
          session.banner
        ) : lostConnection ? (
          <p
            className="mt-4 flex items-center gap-2 rounded-xl border border-[var(--ns-warn)] bg-[var(--ns-panel)] px-3 py-2 text-sm text-[var(--ns-warn)]"
            role="status"
          >
            <WifiOff className="size-4 shrink-0" aria-hidden />
            Lost connection, retrying…
          </p>
        ) : null}

        {session && (!lineupReady || lineupUpdate !== "idle") ? (
          <LineupUpdateNotice
            phase={lineupUpdate}
            log={lineupUpdateLog}
            onUpdate={() => {
              if (!session.updateNightscreen || lineupUpdate === "working") return
              setLineupUpdate("working")
              setLineupUpdateLog("")
              void session
                .updateNightscreen()
                .then((result) => {
                  setLineupUpdateLog(result.log)
                  setLineupUpdate(result.state === "ok" ? "ok" : "error")
                  if (result.state === "ok") void refreshStatus()
                })
                .catch(() => setLineupUpdate("error"))
            }}
          />
        ) : null}

        {lineupOpen ? (
          <LineupView
            key={channel?.id ?? "everything"}
            store={store}
            channel={channel}
            hours={lineupHoursOf((store.policy as { lineupHours?: unknown }).lineupHours)}
            lineupReady={lineupReady}
            watchHere={!session && !browserHolds && onAir && !!np}
            onBack={() => setLineupView(false)}
            onStart={() => runAction("start")}
            onAddTitles={() => setDrawer("add")}
            onChooseShelf={() => {
              if (navTrigger.current && getComputedStyle(navTrigger.current).display !== "none") setNavOpen(true)
              const edit = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Edit channels")
              edit?.click()
              queueMicrotask(() => {
                document.querySelector<HTMLElement>(`[aria-label="Edit ${channelLabel(channel)}"]`)?.click()
              })
            }}
          />
        ) : (
        <div ref={stage} className="mt-10 space-y-12">
          <Hero
            store={store}
            channel={channel}
            enabledCount={enabledCount}
            setupFailures={setupFailures}
            onFinishSetup={() => setDrawer("settings")}
            onAddTitles={() => setDrawer("add")}
            pending={pending}
            startTransition={startTransition}
            onAction={runAction}
            onStore={setStore}
            onRefresh={refreshStatus}
            onError={setActionError}
            watchHere={!session}
            watchingOn={browserHolds ? deviceName(browserDevice) : null}
            onTakeBack={reclaim}
          />

          {errorText ? (
            <p className="break-words text-sm text-[var(--ns-warn)]" role="alert">
              {errorText}
            </p>
          ) : store.runtime.notice && !(browserHolds && store.runtime.notice === `Watching on ${browserDevice}`) ? (
            <p className="break-words text-sm text-[var(--ns-muted)]" role="status">
              {store.runtime.notice}
            </p>
          ) : null}

          <section aria-labelledby="shelf-heading">
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--ns-line)] pt-5">
              <div className="flex flex-wrap items-baseline gap-x-3">
                <h2 id="shelf-heading" className="ns-kicker">
                  The shelf
                </h2>
                <span className="ns-kicker text-[var(--ns-moss-text)]">
                  · {channel ? `${channel.name} · ${enabledCount} on` : `All titles · ${shelfOnCount} of ${store.shows.length} on`}
                </span>
              </div>
              <button
                type="button"
                className="ns-key gap-1.5 px-4 py-1.5 text-sm"
                aria-haspopup="dialog"
                onClick={() => setDrawer("add")}
              >
                <Plus className="size-4" aria-hidden />
                Add titles
              </button>
            </div>
            <Shelf store={store} channel={channel} onPatch={patchShow} onRemove={removeShow} onError={reportError} />
          </section>

          {session ? <HostedStopNightscreen /> : null}
        </div>
        )}
      </main>

      <Drawer open={drawer === "add"} onClose={() => setDrawer(null)} kicker="The shelf" title="Add to your shelf">
        <div className="space-y-6">
          <div className="space-y-2">
            <Label htmlFor="search">Search shows and films</Label>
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
            {actionError && drawer === "add" ? (
              <p className="break-words text-xs text-[var(--ns-warn)]" role="alert">
                {actionError}
              </p>
            ) : null}
            {searchActive && results.length > 0 && (
              <ul className="ns-results max-h-72 overflow-auto">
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
                        <span className="text-xs text-[var(--ns-link)]">{already ? "Added" : "Add"}</span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>

          {drawer === "add" ? (
            <Discover
              addedImdbIds={new Set(store.shows.map((s) => s.imdbId))}
              disabled={pending}
              onAdd={(imdbId) => void addShow(imdbId)}
            />
          ) : null}
        </div>
      </Drawer>

      <SettingsDrawer
        open={drawer === "settings"}
        onClose={() => setDrawer(null)}
        store={store}
        unsaved={unsaved}
        onDiscard={(key) => setUnsaved((prev) => omit(prev, [key]))}
        savePolicy={(patch) => void savePolicy(patch).catch(reportError)}
        onShows={(shows, channels) => setStore((prev) => ({ ...prev, shows, ...(channels ? { channels } : {}) }))}
        onSetupReport={onSetupReport}
      />
    </div>
  )
}

function omit<T extends object>(from: T, keys: string[]): T {
  return Object.fromEntries(Object.entries(from).filter(([key]) => !keys.includes(key))) as T
}
