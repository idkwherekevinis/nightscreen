"use client"

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react"
import {
  ArrowLeftRight,
  GripVertical,
  ListVideo,
  Play,
  Plus,
  Radio,
  Search,
  Shuffle,
  X,
} from "lucide-react"
import { PosterArt } from "@/components/poster-art"
import { UpcomingPanel } from "@/components/upcoming-panel"
import { WatchLink } from "@/components/watch/watch-link"
import { usePoll } from "@/hooks/use-poll"
import { apiErrorMessage, apiFetch } from "@/lib/api"
import { channelLabel, showsInChannel } from "@/lib/channels"
import {
  dateHeading,
  episodeLabel,
  formatClock,
  formatDuration,
  insertLineup,
  lineupHoursOf,
  lineupPath,
  lockedCount,
  previewStarts,
  progressRatio,
  remainingMinutes,
  removeLineup,
  reorderLineup,
  shuffleLineup,
  sourceFor,
  swapLineup,
  windowFull,
} from "@/lib/lineup-ui"
import type { Lineup, LineupConflict, LineupEntry, LineupHours, LineupRequest } from "@/lib/lineup-contract"
import type { AllowlistedShow, AppStore, Channel } from "@/lib/types"

type Picker = {
  mode: "insert" | "swap"
  index: number
  end: boolean
  id?: string
  scope: "channel" | "shelf"
  query: string
  returnFocus: string
}

type Notice = { text: string; error?: boolean; undo?: () => void }

export function LineupView({
  store,
  channel,
  hours,
  onBack,
  onStart,
  onAddTitles,
  onChooseShelf,
  lineupReady = true,
  watchHere = false,
}: {
  store: AppStore
  channel: Channel | null
  hours: LineupHours
  onBack: () => void
  onStart: () => void
  onAddTitles: () => void
  onChooseShelf: () => void
  lineupReady?: boolean
  /** Offer playing the channel in this browser, as the hero does. */
  watchHere?: boolean
}) {
  const channelId = channel?.id ?? null
  const name = channelLabel(channel)
  const [lineup, setLineup] = useState<Lineup | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [picker, setPicker] = useState<Picker | null>(null)
  const [tab, setTab] = useState<"schedule" | "upcoming">("schedule")
  const [notice, setNotice] = useState<Notice | null>(null)
  const [added, setAdded] = useState<string[]>([])
  const [now, setNow] = useState(() => Date.now())
  const [drag, setDrag] = useState<{ id: string; from: number; over: number } | null>(null)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const liveRef = useRef<HTMLParagraphElement>(null)
  const saved = useRef<Lineup | null>(null)
  const undoLineup = useRef<Lineup | null>(null)
  const queue = useRef(Promise.resolve())
  const dragging = useRef(false)
  const pointer = useRef<{ id: string; from: number; over: number; startY: number; active: boolean } | null>(null)

  const announce = (text: string) => {
    if (liveRef.current) liveRef.current.textContent = text
  }

  const load = useCallback(async () => {
    if (dragging.current) return
    try {
      const res = await apiFetch(lineupPath(channelId), { cache: "no-store" })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(apiErrorMessage(body, "Couldn't load this lineup"))
      const next = body as Lineup
      const before = new Set((saved.current?.entries ?? []).map((entry) => entry.id))
      setLineup((prev) => {
        if (prev && next.revision === prev.revision && dragging.current) return prev
        return next
      })
      if (saved.current && next.revision !== saved.current.revision) {
        const fresh = next.entries.filter((entry) => !before.has(entry.id)).map((entry) => entry.id)
        if (fresh.length) setAdded(fresh)
      }
      saved.current = next
      setLoadError(null)
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Couldn't load this lineup")
    } finally {
      setLoading(false)
    }
  }, [channelId])

  usePoll(() => load(), 15000, { enabled: lineupReady })
  usePoll(() => setNow(Date.now()), 30000)

  const hoursSeen = useRef(hours)
  useEffect(() => {
    if (hoursSeen.current === hours) return
    hoursSeen.current = hours
    if (lineupReady) void load()
  }, [hours, load, lineupReady])

  useEffect(() => {
    titleRef.current?.focus({ preventScroll: true })
  }, [channelId])

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return
      if (document.querySelector("dialog[open], .ns-side-open")) return
      if (drag) {
        e.preventDefault()
        setDrag(null)
        dragging.current = false
        pointer.current = null
      } else if (picker) {
        e.preventDefault()
        closePicker()
      }
    }
    window.addEventListener("keydown", onKey as EventListener)
    return () => window.removeEventListener("keydown", onKey as EventListener)
  })

  const shows = store.shows
  const showOf = (id: string) => shows.find((s) => s.id === id)
  const eligible = showsInChannel(shows, channel).filter((s) => s.enabled)
  const entries = useMemo(() => lineup?.entries ?? [], [lineup])
  const locked = lockedCount(entries)
  const full = lineup ? windowFull(lineup, hours, now) : false
  const windowEnd = now + hours * 60000 * 60
  const playing = entries[0]?.status === "playing"
  const canStart = !loading && !loadError && entries.length > 0 && !playing && !store.runtime.running

  const preview = drag && lineup ? movePreview(entries, drag.from, drag.over) : entries
  const starts = previewStarts(preview, now)

  function closePicker() {
    const focus = picker?.returnFocus
    setPicker(null)
    if (focus) queueMicrotask(() => document.querySelector<HTMLElement>(focus)?.focus())
  }

  function remember(prev: Lineup, text: string) {
    undoLineup.current = prev
    setNotice({
      text,
      undo: () => {
        const restore = undoLineup.current
        if (!restore) return
        undoLineup.current = null
        setNotice(null)
        void persist(
          {
            channelId: restore.channelId,
            revision: saved.current?.revision ?? restore.revision,
            entries: [...restore.entries, ...restore.reserve],
          },
          restore,
        )
      },
    })
    announce(text)
  }

  async function persist(request: LineupRequest, optimistic?: Lineup) {
    const previous = saved.current
    if (optimistic) setLineup(optimistic)
    setSaveError(null)
    setAdded([])
    const run = queue.current.then(async () => {
      const body = { ...request, revision: saved.current?.revision ?? request.revision }
      const res = await apiFetch("/api/lineup", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
      const data = await res.json().catch(() => ({}))
      if (res.status === 409 && data?.error === "revision_conflict") {
        const current = (data as LineupConflict).current
        saved.current = current
        setLineup(current)
        setPicker(null)
        setDrag(null)
        setNotice({
          text: "This lineup changed on another device. Showing the current plan.",
          error: true,
        })
        announce("This lineup changed on another device. Showing the current plan.")
        return
      }
      if (!res.ok) {
        if (previous) setLineup(previous)
        setSaveError("Couldn't save this lineup. Try again.")
        setNotice(null)
        undoLineup.current = null
        return
      }
      const next = data as Lineup
      const before = new Set((previous?.entries ?? []).map((e) => e.id))
      saved.current = next
      setLineup(next)
      const fresh = next.entries.filter((e) => !before.has(e.id)).map((e) => e.id)
      if (fresh.length && previous) setAdded(fresh)
    })
    queue.current = run.catch(() => undefined)
    await run
  }

  function apply(request: LineupRequest, optimistic: Lineup, text?: string) {
    if (saved.current && text) remember(saved.current, text)
    else {
      undoLineup.current = null
      setNotice(null)
    }
    const visible = optimistic.entries
    setLineup({ ...optimistic, entries: visible })
    void persist(request, optimistic)
  }

  function onReorder(from: number, to: number) {
    if (!lineup || from === to) return
    const request = reorderLineup(lineup, from, to)
    const nextEntries = movePreview(lineup.entries, from, to)
    const row = nextEntries[to]
    const name = showOf(row.showId)?.name ?? "Title"
    apply(
      request,
      { ...lineup, entries: nextEntries },
      `Moved ${name} to position ${to + 1}, starting at ${formatClock(starts[to] ?? row.startsAt)}.`,
    )
  }

  const pickerShows = useMemo(() => {
    if (!picker) return []
    const pool = picker.scope === "shelf" ? shows.filter((s) => s.enabled) : eligible
    const q = picker.query.trim().toLocaleLowerCase()
    const swapping = picker.mode === "swap" ? entries.find((e) => e.id === picker.id) : null
    return pool.filter((show) => {
      if (swapping && swapping.showId === show.id) return false
      if (show.kind === "movie" && entries.some((e) => e.showId === show.id && e.id !== swapping?.id)) return false
      return !q || [show.name, ...(show.aliases ?? [])].some((n) => n.toLocaleLowerCase().includes(q))
    })
  }, [picker, shows, eligible, entries])

  function pickShow(show: AllowlistedShow) {
    if (!lineup || !picker) return
    const source = sourceFor(show, channel)
    if (picker.mode === "swap" && picker.id) {
      const request = swapLineup(lineup, picker.id, show.id, source)
      const next = {
        ...lineup,
        entries: lineup.entries.map((entry) =>
          entry.id === picker.id ? { ...entry, showId: show.id, source, kind: show.kind === "movie" ? "movie" : "series" } : entry,
        ),
      } as Lineup
      apply(request, next, `Swapped for ${show.name}.`)
    } else {
      const request = insertLineup(lineup, picker.end ? lineup.entries.length : picker.index, show.id, source, full, picker.end)
      apply(request, lineup, `Inserted ${show.name}.`)
    }
    setPicker(null)
  }

  useEffect(() => {
    if (picker) document.getElementById("lt-search")?.focus()
  }, [picker])

  function startDrag(id: string, from: number, startY: number) {
    pointer.current = { id, from, over: from, startY, active: false }
    dragging.current = true
    const move = (ev: PointerEvent) => {
      const p = pointer.current
      if (!p) return
      if (!p.active && Math.abs(ev.clientY - p.startY) < 5) return
      p.active = true
      const rows = [...document.querySelectorAll<HTMLElement>(".ns-lineup-item")]
      let over = locked
      rows.forEach((row, i) => {
        if (i < locked) return
        const box = row.getBoundingClientRect()
        if (ev.clientY > box.top + box.height / 2) over = i
      })
      p.over = over
      setDrag({ id: p.id, from: p.from, over })
    }
    const up = () => {
      const p = pointer.current
      pointer.current = null
      dragging.current = false
      setDrag(null)
      window.removeEventListener("pointermove", move)
      window.removeEventListener("pointerup", up)
      window.removeEventListener("pointercancel", up)
      if (p?.active && p.over !== p.from) onReorder(p.from, p.over)
    }
    window.addEventListener("pointermove", move)
    window.addEventListener("pointerup", up)
    window.addEventListener("pointercancel", up)
  }

  const narrow = typeof window !== "undefined" && window.matchMedia("(max-width: 1199px)").matches

  return (
    <section id="lt-view" className="ns-lineup" aria-labelledby="lt-title">
      <p ref={liveRef} className="sr-only" aria-live="polite" />
      <header className="ns-lineup-header">
        <div>
          <p className="ns-kicker ns-lineup-channel">{name}</p>
          <h1 id="lt-title" ref={titleRef} className="font-display" tabIndex={-1}>
            Lineup
          </h1>
        </div>
        <div className="ns-lineup-header-right">
          <span className="ns-lineup-day">{dateHeading(new Date(now))}</span>
          {canStart ? (
            <button type="button" className="ns-key ns-key-hl ns-lineup-btn" onClick={onStart}>
              <Play aria-hidden />
              Start TV mode
            </button>
          ) : null}
          {watchHere ? <WatchLink className="ns-key ns-key-hl ns-lineup-btn [&_svg]:size-4" /> : null}
          <button type="button" className="ns-lineup-link" data-focus="back" onClick={onBack}>
            Back to channel
          </button>
        </div>
      </header>

      <div className="ns-lineup-toggle" role="tablist" aria-label="Lineup view">
        <button
          type="button"
          role="tab"
          id="lt-tab-schedule"
          aria-controls="lt-schedule"
          aria-selected={tab === "schedule"}
          tabIndex={tab === "schedule" ? 0 : -1}
          data-focus="tab-schedule"
          onClick={() => setTab("schedule")}
          onKeyDown={(e) => onTabKey(e, tab, setTab)}
        >
          Next {hours} hours
        </button>
        <button
          type="button"
          role="tab"
          id="lt-tab-upcoming"
          aria-controls="lt-upcoming"
          aria-selected={tab === "upcoming"}
          tabIndex={tab === "upcoming" ? 0 : -1}
          data-focus="tab-upcoming"
          onClick={() => setTab("upcoming")}
          onKeyDown={(e) => onTabKey(e, tab, setTab)}
        >
          Upcoming
        </button>
      </div>

      {saveError ? (
        <p className="ns-lineup-save-error" role="alert">
          {saveError}
        </p>
      ) : null}

      <div className="ns-lineup-grid" data-tab={tab}>
        <section
          id="lt-schedule"
          className="ns-lineup-schedule"
          aria-labelledby={narrow ? "lt-tab-schedule" : "lt-schedule-title"}
          aria-busy={loading}
          role={narrow ? "tabpanel" : undefined}
        >
          <div className="ns-lineup-section-head">
            <h2 id="lt-schedule-title" className="ns-title">
              Next {hours} hours
            </h2>
            <span className="ns-lineup-range">
              {formatClock(undefined, now)} to {formatClock(undefined, windowEnd)}
            </span>
          </div>

          {!lineupReady ? (
            <p className="text-sm text-[var(--ns-muted)]">Update Nightscreen to load this lineup.</p>
          ) : loading ? (
            <div className="ns-lineup-list ns-lineup-loading" aria-hidden>
              {["lineup-loading-1", "lineup-loading-2", "lineup-loading-3", "lineup-loading-4", "lineup-loading-5", "lineup-loading-6"].map((id) => (
                <div key={id} className="ns-up-event">
                  <span className="ns-skel ns-skel-poster" />
                  <span className="ns-skel-lines">
                    <span className="ns-skel" />
                    <span className="ns-skel" />
                  </span>
                </div>
              ))}
              <p className="sr-only" role="status">
                Loading lineup
              </p>
            </div>
          ) : loadError ? (
            <div className="ns-panel ns-lineup-empty" role="alert">
              <h3 className="ns-title">Couldn&apos;t load this lineup</h3>
              <p>{loadError}</p>
              <div className="ns-lineup-empty-actions">
                <button
                  type="button"
                  className="ns-key ns-key-hl ns-lineup-btn"
                  onClick={() => {
                    setLoading(true)
                    void load()
                  }}
                >
                  Try again
                </button>
              </div>
            </div>
          ) : entries.length === 0 ? (
            <div className="ns-panel ns-lineup-empty">
              <ListVideo aria-hidden />
              <h3 className="ns-title">{eligible.length ? "Your lineup is empty" : "Nothing to line up yet"}</h3>
              <p>
                {eligible.length
                  ? "Make a new lineup, or insert a title from your shelf."
                  : `${name} has no titles turned on. Add titles to plan the next ${hours} hours.`}
              </p>
              <div className="ns-lineup-empty-actions">
                {eligible.length ? (
                  <>
                    <button
                      type="button"
                      className="ns-key ns-key-hl ns-lineup-btn"
                      onClick={() => lineup && apply(shuffleLineup(lineup), lineup, "Lineup shuffled.")}
                    >
                      <Shuffle aria-hidden />
                      Make a new lineup
                    </button>
                    <button
                      type="button"
                      className="ns-key ns-lineup-btn"
                      data-focus="insert-end"
                      onClick={() =>
                        setPicker({
                          mode: "insert",
                          index: 0,
                          end: true,
                          scope: "shelf",
                          query: "",
                          returnFocus: '[data-focus="insert-end"]',
                        })
                      }
                    >
                      <Plus aria-hidden />
                      Insert a title
                    </button>
                  </>
                ) : (
                  <>
                    <button type="button" className="ns-key ns-key-hl ns-lineup-btn" onClick={onAddTitles}>
                      <Plus aria-hidden />
                      Add titles
                    </button>
                    {channel ? (
                      <button type="button" className="ns-key ns-lineup-btn" onClick={onChooseShelf}>
                        Choose from your shelf
                      </button>
                    ) : null}
                  </>
                )}
              </div>
              {picker ? (
                <PickerPanel
                  picker={picker}
                  hours={hours}
                  name={name}
                  full={full}
                  entries={entries}
                  shows={shows}
                  choices={pickerShows}
                  now={now}
                  onPicker={setPicker}
                  onPick={pickShow}
                  onClose={closePicker}
                />
              ) : null}
            </div>
          ) : (
            <div className="ns-lineup-list-wrap">
              <ol className="ns-lineup-list" aria-label={`Playing order for ${name}`}>
                {preview.map((entry, index) => {
                  const show = showOf(entry.showId)
                  const startIso = starts[index] ?? entry.startsAt
                  const isPlaying = entry.status === "playing"
                  return (
                    <li key={entry.id} className="ns-lineup-block">
                      {index === 0 && !playing ? (
                        <InsertGap
                          index={0}
                          end={false}
                          label="Insert a title here"
                          open={picker?.mode === "insert" && !picker.end && picker.index === 0}
                          onOpen={() =>
                            setPicker({
                              mode: "insert",
                              index: 0,
                              end: false,
                              scope: eligible.length ? "channel" : "shelf",
                              query: "",
                              returnFocus: '[data-focus="insert-0"]',
                            })
                          }
                        />
                      ) : null}
                      {picker?.mode === "insert" && !picker.end && picker.index === index && index === 0 && !playing ? (
                        <PickerPanel
                          picker={picker}
                          hours={hours}
                          name={name}
                          full={full}
                          entries={entries}
                          shows={shows}
                          choices={pickerShows}
                          now={now}
                          onPicker={setPicker}
                          onPick={pickShow}
                          onClose={closePicker}
                        />
                      ) : null}
                      <div
                        className={`ns-lineup-item${isPlaying ? " ns-lineup-playing" : ""}${added.includes(entry.id) ? " ns-lineup-new" : ""}${drag?.id === entry.id ? " ns-lineup-source" : ""}`}
                        data-key={entry.id}
                      >
                        <div className="ns-lineup-row">
                          {isPlaying ? (
                            <span className="ns-lineup-playing-icon" aria-hidden>
                              <Radio />
                            </span>
                          ) : (
                            <button
                              type="button"
                              className="ns-lineup-handle"
                              data-focus={`handle-${entry.id}`}
                              aria-label={`Reorder ${show?.name ?? "title"}, position ${index + 1} of ${preview.length}`}
                              onKeyDown={(e) => {
                                let to: number | null = null
                                if (e.key === "ArrowUp") to = index - 1
                                if (e.key === "ArrowDown") to = index + 1
                                if (e.key === "Home") to = locked
                                if (e.key === "End") to = preview.length - 1
                                if (to === null) return
                                e.preventDefault()
                                onReorder(index, to)
                                queueMicrotask(() =>
                                  document.querySelector<HTMLElement>(`[data-focus="handle-${entry.id}"]`)?.focus(),
                                )
                              }}
                              onPointerDown={(e) => {
                                if (e.button !== 0 || !e.isPrimary) return
                                e.preventDefault()
                                startDrag(entry.id, index, e.clientY)
                              }}
                            >
                              <GripVertical aria-hidden />
                            </button>
                          )}
                          <span className="ns-lineup-time">{formatClock(isPlaying ? entry.startsAt : startIso)}</span>
                          <span className="ns-poster ns-lineup-poster">
                            <PosterArt src={show?.poster} name={show?.name} sizes="36px" textClass="text-[11px]" />
                          </span>
                          <div className="ns-lineup-info">
                            {isPlaying ? <span className="ns-lineup-now">Now playing</span> : null}
                            <div className="ns-lineup-name-line">
                              <span className="ns-lineup-name" title={show?.name}>
                                {show?.name ?? "Unknown title"}
                              </span>
                              {added.includes(entry.id) ? <span className="ns-lineup-added">Added</span> : null}
                            </div>
                            <div className="ns-lineup-meta">
                              <span className="ns-lineup-mobile-time">{formatClock(isPlaying ? entry.startsAt : startIso)} · </span>
                              <span className="ns-lineup-episodes">{episodeLabel(entry, show)}</span>
                              <span className="ns-lineup-mobile-duration"> · {formatDuration(entry.durationMinutes)}</span>
                              {entry.source === "shelf" ? <span> · from your shelf</span> : null}
                              {isPlaying ? (
                                <>
                                  <span className="ns-lineup-left-dot"> · </span>
                                  <span className="ns-lineup-left">{remainingMinutes(entry, now)} min left</span>
                                </>
                              ) : null}
                            </div>
                            {isPlaying ? (
                              <div
                                className="ns-progress ns-lineup-progress"
                                role="progressbar"
                                aria-label="Episode progress"
                                aria-valuemin={0}
                                aria-valuemax={100}
                                aria-valuenow={Math.round(progressRatio(entry, now) * 100)}
                              >
                                <div style={{ transform: `scaleX(${progressRatio(entry, now)})` }} />
                              </div>
                            ) : null}
                          </div>
                          <span className="ns-lineup-duration">{formatDuration(entry.durationMinutes)}</span>
                          <div className="ns-lineup-actions">
                            {isPlaying ? null : (
                              <>
                                <button
                                  type="button"
                                  className="ns-lineup-swap"
                                  data-focus={`swap-${entry.id}`}
                                  aria-label={`Swap ${show?.name ?? "title"}`}
                                  aria-expanded={picker?.mode === "swap" && picker.id === entry.id}
                                  onClick={() => {
                                    if (picker?.mode === "swap" && picker.id === entry.id) closePicker()
                                    else
                                      setPicker({
                                        mode: "swap",
                                        index,
                                        end: false,
                                        id: entry.id,
                                        scope: "channel",
                                        query: "",
                                        returnFocus: `[data-focus="swap-${entry.id}"]`,
                                      })
                                  }}
                                >
                                  <ArrowLeftRight aria-hidden />
                                  <span>Swap</span>
                                </button>
                                <button
                                  type="button"
                                  className="ns-lineup-icon"
                                  data-focus={`remove-${entry.id}`}
                                  aria-label={`Remove ${show?.name ?? "title"} from lineup`}
                                  onClick={() => {
                                    if (!lineup) return
                                    apply(removeLineup(lineup, entry.id), {
                                      ...lineup,
                                      entries: lineup.entries.filter((row) => row.id !== entry.id),
                                    }, `Removed ${show?.name ?? "title"} from this lineup. It's still on your shelf.`)
                                  }}
                                >
                                  <X aria-hidden />
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                      {picker?.mode === "swap" && picker.id === entry.id ? (
                        <PickerPanel
                          picker={picker}
                          hours={hours}
                          name={name}
                          full={full}
                          entries={entries}
                          shows={shows}
                          choices={pickerShows}
                          now={now}
                          onPicker={setPicker}
                          onPick={pickShow}
                          onClose={closePicker}
                        />
                      ) : null}
                      {index < preview.length - 1 ? (
                        <>
                          <InsertGap
                            index={index + 1}
                            end={false}
                            label={`Insert a title before ${showOf(preview[index + 1].showId)?.name ?? "the next title"}`}
                            open={picker?.mode === "insert" && !picker.end && picker.index === index + 1}
                            onOpen={() =>
                              setPicker({
                                mode: "insert",
                                index: index + 1,
                                end: false,
                                scope: eligible.length ? "channel" : "shelf",
                                query: "",
                                returnFocus: `[data-focus="insert-${index + 1}"]`,
                              })
                            }
                          />
                          {picker?.mode === "insert" && !picker.end && picker.index === index + 1 ? (
                            <PickerPanel
                              picker={picker}
                              hours={hours}
                              name={name}
                              full={full}
                              entries={entries}
                              shows={shows}
                              choices={pickerShows}
                              now={now}
                              onPicker={setPicker}
                              onPick={pickShow}
                              onClose={closePicker}
                            />
                          ) : null}
                        </>
                      ) : null}
                    </li>
                  )
                })}
                <InsertGap
                  index={preview.length}
                  end
                  label="Insert a title at the end"
                  open={picker?.mode === "insert" && picker.end}
                  onOpen={() =>
                    setPicker({
                      mode: "insert",
                      index: preview.length,
                      end: true,
                      scope: eligible.length ? "channel" : "shelf",
                      query: "",
                      returnFocus: '[data-focus="insert-end"]',
                    })
                  }
                />
                {picker?.mode === "insert" && picker.end ? (
                  <PickerPanel
                    picker={picker}
                    hours={hours}
                    name={name}
                    full={full}
                    entries={entries}
                    shows={shows}
                    choices={pickerShows}
                    now={now}
                    onPicker={setPicker}
                    onPick={pickShow}
                    onClose={closePicker}
                  />
                ) : null}
              </ol>
              <footer className="ns-lineup-footer">
                <p>
                  Always planned {hours} hours ahead.
                  <span>As each show finishes, more from {name} is added to the end.</span>
                </p>
                <button
                  type="button"
                  className="ns-key ns-lineup-btn"
                  data-focus="shuffle"
                  onClick={() => lineup && apply(shuffleLineup(lineup), { ...lineup, entries: lineup.entries.filter((e) => e.status === "playing"), reserve: [] }, "Lineup shuffled.")}
                >
                  <Shuffle aria-hidden />
                  Shuffle
                </button>
              </footer>
            </div>
          )}
          {!loading && !loadError && entries.length > 0 && !full ? (
            <p className="ns-lineup-short">There aren&apos;t enough other titles in this channel to fill {hours} hours.</p>
          ) : null}
          <p id="lt-help" className="sr-only">
            Drag to reorder, or use the Up and Down arrow keys.
          </p>
        </section>

        <UpcomingPanel
          store={store}
          now={new Date(now)}
          enabled={lineupReady}
          onNotice={(text, undo) => setNotice({ text, undo })}
        />
      </div>

      {notice ? (
        <div className={`ns-lineup-notice${notice.error ? " ns-lineup-notice-error" : ""}`} role={notice.error ? "alert" : "status"}>
          <span>{notice.text}</span>
          <div>
            {notice.undo ? (
              <button type="button" className="ns-lineup-link" data-focus="undo" onClick={() => notice.undo?.()}>
                Undo
              </button>
            ) : null}
            <button type="button" className="ns-lineup-icon" aria-label="Dismiss message" onClick={() => setNotice(null)}>
              <X aria-hidden />
            </button>
          </div>
        </div>
      ) : null}
    </section>
  )
}

function InsertGap({
  index,
  end,
  label,
  open,
  onOpen,
}: {
  index: number
  end: boolean
  label: string
  open: boolean
  onOpen: () => void
}) {
  return (
    <div className={`ns-lineup-gap${end ? " ns-lineup-gap-end" : ""}`}>
      <button
        type="button"
        className="ns-lineup-insert"
        data-focus={end ? "insert-end" : `insert-${index}`}
        data-index={index}
        data-end={end}
        aria-label={label}
        title={label}
        aria-expanded={open}
        onClick={onOpen}
      >
        <span className="ns-lineup-insert-circle">
          <Plus aria-hidden />
        </span>
        {end ? <span>Insert at the end</span> : null}
      </button>
    </div>
  )
}

function PickerPanel({
  picker,
  hours,
  name,
  full,
  entries,
  shows,
  choices,
  now,
  onPicker,
  onPick,
  onClose,
}: {
  picker: Picker
  hours: LineupHours
  name: string
  full: boolean
  entries: LineupEntry[]
  shows: AllowlistedShow[]
  choices: AllowlistedShow[]
  now: number
  onPicker: (picker: Picker) => void
  onPick: (show: AllowlistedShow) => void
  onClose: () => void
}) {
  const swapping = picker.mode === "swap" ? entries.find((e) => e.id === picker.id) : null
  const before = picker.end ? null : entries[picker.index]
  const title = swapping
    ? `Swap ${shows.find((s) => s.id === swapping.showId)?.name ?? "title"}`
    : picker.end
      ? "Insert at the end"
      : before
        ? `Insert before ${shows.find((s) => s.id === before.showId)?.name ?? "title"}`
        : "Insert a title"
  const note =
    picker.end && full
      ? `These ${hours} hours are full. Your choice replaces the final title, which moves to reserve.`
      : `Titles pushed past ${formatClock(undefined, now + hours * 3600000)} stay in reserve.`

  return (
    <div className="ns-lineup-picker" id="lt-picker" role="group" aria-labelledby="lt-picker-title">
      <div className="ns-lineup-picker-head">
        <h3 id="lt-picker-title">{title}</h3>
        <button type="button" className="ns-lineup-icon" aria-label="Close picker" onClick={onClose}>
          <X aria-hidden />
        </button>
      </div>
      <div className="ns-lineup-picker-tools">
        <label className="ns-lineup-search">
          <Search aria-hidden />
          <span className="sr-only">Search titles</span>
          <input
            id="lt-search"
            type="search"
            autoComplete="off"
            placeholder="Search titles"
            value={picker.query}
            onChange={(e) => onPicker({ ...picker, query: e.target.value })}
            onKeyDown={(e) => {
              const options = [...document.querySelectorAll<HTMLButtonElement>(".ns-lineup-choice:not(:disabled)")]
              if (e.key === "ArrowDown") {
                e.preventDefault()
                options[0]?.focus()
              } else if (e.key === "Enter") {
                e.preventDefault()
                options[0]?.click()
              }
            }}
          />
        </label>
        <div className="ns-lineup-scopes" role="group" aria-label="Choose titles from">
          <button
            type="button"
            className="ns-chip"
            aria-pressed={picker.scope === "channel"}
            onClick={() => onPicker({ ...picker, scope: "channel" })}
          >
            {name}
          </button>
          <button
            type="button"
            className="ns-chip"
            aria-pressed={picker.scope === "shelf"}
            onClick={() => onPicker({ ...picker, scope: "shelf" })}
          >
            Whole shelf
          </button>
        </div>
      </div>
      <div className="ns-results ns-lineup-choices" id="lt-choices">
        {choices.length === 0 ? (
          <div className="ns-lineup-none">
            <p>{picker.query ? `No titles match "${picker.query}".` : "No other titles here."}</p>
            {picker.scope === "channel" ? (
              <button type="button" className="ns-lineup-link" onClick={() => onPicker({ ...picker, scope: "shelf" })}>
                Search your whole shelf
              </button>
            ) : null}
          </div>
        ) : (
          choices.map((show) => {
            const binge = show.bingeCount ?? 3
            const duration = (show.runtimeMinutes || 22) * (show.kind === "movie" ? 1 : binge)
            const startIndex = picker.mode === "swap" ? picker.index : picker.end ? Math.max(0, entries.length - (full ? 1 : 0)) : picker.index
            const start = entries[startIndex]?.startsAt ?? new Date(now).toISOString()
            return (
              <button
                key={show.id}
                type="button"
                className="ns-result-row ns-lineup-choice"
                data-show={show.id}
                onClick={() => onPick(show)}
                onKeyDown={(e) => {
                  const options = [...document.querySelectorAll<HTMLButtonElement>(".ns-lineup-choice:not(:disabled)")]
                  const i = options.indexOf(e.currentTarget)
                  if (e.key === "ArrowDown") {
                    e.preventDefault()
                    options[Math.min(i + 1, options.length - 1)]?.focus()
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault()
                    ;(i === 0 ? document.getElementById("lt-search") : options[i - 1])?.focus()
                  }
                }}
              >
                <span className="ns-poster ns-lineup-choice-poster">
                  <PosterArt src={show.poster} name={show.name} sizes="28px" textClass="text-[10px]" />
                </span>
                <span className="ns-lineup-choice-info">
                  <span className="ns-lineup-name">{show.name}</span>
                  <span className="ns-lineup-meta">
                    {show.kind === "movie" ? "Film" : `E${nextEpisode(entries, show)}`}
                    {picker.scope === "shelf" && !entries.some((e) => e.showId === show.id) ? "" : ""}
                  </span>
                </span>
                <span className="ns-lineup-choice-time">
                  {formatDuration(duration)}
                  <span>Starts {formatClock(start)}</span>
                </span>
              </button>
            )
          })
        )}
      </div>
      <p className="ns-lineup-picker-note">{note}</p>
    </div>
  )
}

function nextEpisode(entries: LineupEntry[], show: AllowlistedShow) {
  const used = entries.filter((e) => e.showId === show.id)
  const last = used.at(-1)
  return (last?.endEpisode ?? last?.startEpisode ?? 0) + 1
}

function movePreview(entries: LineupEntry[], from: number, to: number) {
  const next = [...entries]
  const [row] = next.splice(from, 1)
  next.splice(to, 0, row)
  return next
}

function onTabKey(
  e: ReactKeyboardEvent,
  tab: "schedule" | "upcoming",
  setTab: (tab: "schedule" | "upcoming") => void,
) {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return
  e.preventDefault()
  const next = e.key === "Home" ? "schedule" : e.key === "End" ? "upcoming" : tab === "schedule" ? "upcoming" : "schedule"
  setTab(next)
  queueMicrotask(() => document.querySelector<HTMLElement>(`[data-focus="tab-${next}"]`)?.focus())
}

export { lineupHoursOf }
