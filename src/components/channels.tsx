"use client"

import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent } from "react"
import { Pencil, Plus, SkipForward, Trash2 } from "lucide-react"
import { ChannelName } from "@/components/channel-name"
import { Button } from "@/components/ui/button"
import { usePaused } from "@/components/session"
import { addToShelf, ShelfSearch, useShelfSearch } from "@/components/shelf-search"
import { clearDrafts, useDraft } from "@/hooks/use-draft"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  EVERYTHING,
  MAX_CHANNELS,
  MAX_CHANNEL_NAME,
  activeChannel,
  channelHasShow,
  channelLabel,
  describeChannelOverrides,
  enabledInChannel,
  type ChannelPatch,
} from "@/lib/channels"
import { apiErrorMessage, apiFetch } from "@/lib/api"
import { MAX_BINGE, MIN_BINGE } from "@/lib/show-settings"
import type { AllowlistedShow, AppStore, Channel } from "@/lib/types"

const BINGE_CHOICES = Array.from({ length: MAX_BINGE - MIN_BINGE + 1 }, (_, i) => MIN_BINGE + i)

async function send(url: string, method: string, body?: unknown): Promise<AppStore> {
  const res = await apiFetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(apiErrorMessage(data, "That didn't work"))
  return data as AppStore
}

/**
 * The channel strip on the panel: pick where the next episode comes from
 * (Everything, or one of your channels), make a channel, edit or delete one.
 */
export function Channels({
  store,
  onStore,
  onError,
  onPicked,
  allowReselect = false,
}: {
  store: AppStore
  onStore: (store: AppStore) => void
  onError: (message: string | null) => void
  /** Called after a channel row is chosen, including the one already on. */
  onPicked?: (channelId: string | null) => void
  /** Lineup uses a second click on the active channel to go back. */
  allowReselect?: boolean
}) {
  const headingId = useId()
  const channels = store.channels ?? []
  const active = activeChannel(store)
  const [busy, setBusy] = useState(false)
  const paused = usePaused()
  // "new", a channel id being edited, or null.
  const [editing, setEditing] = useState<string | null>(null)
  const [managing, setManaging] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const chips = useRef<(HTMLDivElement | null)[]>([])
  // A status poll can replace the store while an add is in flight, and the form
  // that asked can be gone by the time it answers.
  const latestStore = useRef(store)
  useEffect(() => {
    latestStore.current = store
  }, [store])
  const onShows = (shows: AllowlistedShow[]) => onStore({ ...latestStore.current, shows })

  const onAir = store.runtime.running
  const np = store.runtime.nowPlaying
  const npShow = np ? store.shows.find((s) => s.id === np.showId) : undefined
  // The episode on screen came from another channel; the next pick won't.
  const fromElsewhere = onAir && !!active && !!npShow && !channelHasShow(active, npShow)

  /** Run a request; answers with its error message, or null when it worked. */
  async function attempt(task: () => Promise<AppStore>): Promise<string | null> {
    setBusy(true)
    try {
      onStore(await task())
      return null
    } catch (err) {
      return err instanceof Error ? err.message : "That didn't work"
    } finally {
      setBusy(false)
    }
  }

  /** Run a request; its error shows with the panel's other errors. */
  async function run(task: () => Promise<AppStore>): Promise<boolean> {
    onError(null)
    const failed = await attempt(task)
    if (failed) onError(failed)
    return !failed
  }

  function pick(channelId: string | null, now = false) {
    if (!now && channelId === (active?.id ?? null)) {
      if (allowReselect) onPicked?.(channelId)
      return
    }
    void run(() => send("/api/tv", "POST", { action: "channel", channelId, now }))
  }

  /** Show the new name at once; a failed PATCH puts the old one back. */
  async function rename(channel: Channel, name: string) {
    const previous = channel.name
    onError(null)
    onStore({
      ...store,
      channels: (store.channels ?? []).map((row) => (row.id === channel.id ? { ...row, name } : row)),
    })
    try {
      onStore(await send(`/api/channels/${encodeURIComponent(channel.id)}`, "PATCH", { name }))
    } catch (err) {
      onStore({
        ...store,
        channels: (store.channels ?? []).map((row) => (row.id === channel.id ? { ...row, name: previous } : row)),
      })
      onError(err instanceof Error ? err.message : "That didn't work")
      throw err
    }
  }

  const options: (Channel | null)[] = [null, ...channels]
  const checkedIndex = active ? options.findIndex((c) => c?.id === active.id) : 0

  // Arrow keys move between chips; Space or Enter picks one (a switch is a
  // request to the server, so it doesn't happen on every arrow press).
  function onChipKey(e: KeyboardEvent<HTMLDivElement>, index: number) {
    if (e.target !== e.currentTarget) return
    const last = options.length - 1
    let next: number | null = null
    if (e.key === "ArrowRight" || e.key === "ArrowDown") next = index === last ? 0 : index + 1
    if (e.key === "ArrowLeft" || e.key === "ArrowUp") next = index === 0 ? last : index - 1
    if (e.key === "Home") next = 0
    if (e.key === "End") next = last
    if (next === null) return
    e.preventDefault()
    chips.current[next]?.focus()
  }

  const editingChannel = editing && editing !== "new" ? channels.find((c) => c.id === editing) : undefined

  return (
    <section aria-labelledby={headingId} className="space-y-3">
      <p id={headingId} className="ns-kicker ml-4">
        Channels
      </p>

      <div
        role="radiogroup"
        aria-labelledby={headingId}
        className="ns-channels"
        style={{ "--i": Math.max(checkedIndex, 0) } as CSSProperties}
      >
        <span className="ns-glide" aria-hidden />
        {options.map((channel, index) => {
          const checked = index === checkedIndex
          const on = enabledInChannel(store, channel)
          const label = channelLabel(channel)
          return (
            <div
              key={channel?.id ?? "everything"}
              ref={(el) => {
                chips.current[index] = el
              }}
              role="radio"
              aria-checked={checked}
              aria-disabled={busy || paused}
              tabIndex={checked ? 0 : -1}
              data-empty={on === 0}
              className="ns-channel"
              title={
                on === 0
                  ? channel
                    ? `No show in ${label} is turned on`
                    : "No show is turned on"
                  : `${on} show${on === 1 ? "" : "s"} on`
              }
              onClick={() => {
                if (busy || paused) return
                pick(channel?.id ?? null)
                if (!(allowReselect && (channel?.id ?? null) === (active?.id ?? null))) onPicked?.(channel?.id ?? null)
              }}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault()
                  if (!(busy || paused)) {
                    pick(channel?.id ?? null)
                    if (!(allowReselect && (channel?.id ?? null) === (active?.id ?? null))) onPicked?.(channel?.id ?? null)
                  }
                  return
                }
                onChipKey(e, index)
              }}
            >
              {channel ? (
                <ChannelName
                  name={channel.name}
                  disabled={busy || paused}
                  renameOnClick={checked}
                  onSave={(name) => rename(channel, name)}
                />
              ) : (
                <span className="min-w-0 truncate">{label}</span>
              )}
              <span className="ns-channel-count">
                {on}
                <span className="sr-only"> on</span>
              </span>
            </div>
          )
        })}
      </div>

      <div className="flex flex-col items-start gap-1">
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={editing === "new"}
          disabled={busy || (channels.length >= MAX_CHANNELS && editing !== "new")}
          title={channels.length >= MAX_CHANNELS ? `Up to ${MAX_CHANNELS} channels` : undefined}
          onClick={() => {
            setEditing(editing === "new" ? null : "new")
            setManaging(false)
          }}
        >
          <Plus aria-hidden /> New channel
        </Button>
        {channels.length > 0 ? (
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={managing}
            disabled={busy}
            onClick={() => {
              setManaging(!managing)
              setEditing(null)
              setConfirmDelete(null)
            }}
          >
            <Pencil aria-hidden /> Edit channels
          </Button>
        ) : null}
        {fromElsewhere ? (
          <Button size="sm" variant="outline" disabled={busy || paused} onClick={() => pick(active?.id ?? null, true)}>
            <SkipForward /> Switch now
          </Button>
        ) : null}
      </div>
      <p className="ml-4 text-xs text-[var(--ns-muted)]" role="status">
        {fromElsewhere ? `Next pick from ${channelLabel(active)}` : null}
      </p>

      {editing === "new" ? (
        <div className="ns-flyout ns-panel p-4">
          <ChannelForm
            store={store}
            onShows={onShows}
            busy={busy}
            onCancel={() => setEditing(null)}
            onSave={async (body) => {
              const failed = await attempt(() => send("/api/channels", "POST", body))
              if (!failed) setEditing(null)
              return failed
            }}
          />
        </div>
      ) : null}

      {managing ? (
        <ul className="ns-flyout ns-panel overflow-hidden" aria-label="Your channels">
          {channels.map((channel) => {
            const overrides = describeChannelOverrides(channel)
            const count = channel.showIds.length
            if (editingChannel?.id === channel.id) {
              return (
                <li key={channel.id} className="border-b border-[var(--ns-line)] p-2 last:border-b-0">
                  <ChannelForm
                    store={store}
                    channel={channel}
                    onShows={onShows}
                    busy={busy}
                    onCancel={() => setEditing(null)}
                    onSave={async (body) => {
                      const url = `/api/channels/${encodeURIComponent(channel.id)}`
                      const failed = await attempt(() => send(url, "PATCH", body))
                      if (!failed) setEditing(null)
                      return failed
                    }}
                  />
                </li>
              )
            }
            return (
              <li
                key={channel.id}
                className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-[var(--ns-line)] px-3 py-2 text-sm last:border-b-0"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-baseline gap-1 font-medium text-[var(--ns-ink)]">
                    <ChannelName
                      name={channel.name}
                      disabled={busy || paused}
                      onSave={(name) => rename(channel, name)}
                    />
                    {active?.id === channel.id ? <span className="shrink-0 text-[var(--ns-link)]"> · on</span> : null}
                  </div>
                  <p className="text-xs text-[var(--ns-muted)]">
                    {count} show{count === 1 ? "" : "s"}
                    {overrides ? ` · ${overrides}` : ""}
                  </p>
                </div>
                {confirmDelete === channel.id ? (
                  <DeleteConfirm
                    name={channel.name}
                    busy={busy}
                    onKeep={() => setConfirmDelete(null)}
                    onDelete={async () => {
                      const url = `/api/channels/${encodeURIComponent(channel.id)}`
                      if (await run(() => send(url, "DELETE"))) setConfirmDelete(null)
                    }}
                  />
                ) : (
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`Edit ${channel.name}`}
                      title="Rename, pick shows, settings"
                      disabled={busy}
                      onClick={() => setEditing(channel.id)}
                    >
                      <Pencil />
                    </Button>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`Delete ${channel.name}`}
                      disabled={busy}
                      onClick={() => setConfirmDelete(channel.id)}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      ) : null}
    </section>
  )
}

function DeleteConfirm(props: { name: string; busy: boolean; onKeep: () => void; onDelete: () => void }) {
  const paused = usePaused()
  const keep = useRef<HTMLButtonElement>(null)
  // The question replaces the button that was pressed: put focus on its safe answer.
  useEffect(() => keep.current?.focus(), [])
  return (
    <div className="flex basis-full flex-wrap items-center gap-2 sm:basis-auto" role="group" aria-label={`Delete ${props.name}?`}>
      <span className="text-xs text-[var(--ns-warn)]">Delete “{props.name}”? Its shows stay on the shelf.</span>
      <Button size="xs" variant="destructive" disabled={props.busy || paused} onClick={props.onDelete}>
        Delete
      </Button>
      <Button ref={keep} size="xs" variant="outline" disabled={props.busy} onClick={props.onKeep}>
        Keep
      </Button>
    </div>
  )
}

/** Make or edit a channel: its name, its shows and, folded away, its settings. */
function ChannelForm({
  store,
  channel,
  busy,
  onShows,
  onSave,
  onCancel,
}: {
  store: AppStore
  channel?: Channel
  /** The shelf changed from here. */
  onShows: (shows: AllowlistedShow[]) => void
  busy: boolean
  /** Saves; answers with an error to show, or null when it worked. */
  onSave: (body: ChannelPatch) => Promise<string | null>
  onCancel: () => void
}) {
  const base = useId()
  const paused = usePaused()
  const draft = `channel.${channel?.id ?? "new"}`
  const [name, setName] = useDraft(`${draft}.name`, channel?.name ?? "")
  const [pickedIds, setPickedIds] = useDraft<string[]>(
    `${draft}.shows`,
    store.shows.filter((s) => channel && channelHasShow(channel, s)).map((s) => s.imdbId),
  )
  const picked = new Set(pickedIds)
  const search = useShelfSearch(`${draft}.search`)
  const [adding, setAdding] = useState(false)
  const [addError, setAddError] = useState<string | null>(null)
  const filter = search.query.trim()
  const visible = store.shows.filter((s) => s.name.toLowerCase().includes(filter.toLowerCase()))
  const visibleIds = visible.map((s) => s.imdbId)
  // All and None leave the picks the filter hides as they are.
  const hiddenPicks = (ids: string[]) => (filter ? ids.filter((id) => !visibleIds.includes(id)) : [])
  const [binge, setBinge] = useDraft(`${draft}.binge`, channel?.bingeCount ? String(channel.bingeCount) : "")
  const [order, setOrder] = useDraft<string>(`${draft}.order`, channel?.order ?? "")
  const [specials, setSpecials] = useDraft(
    `${draft}.specials`,
    channel?.skipSpecials === undefined ? "" : channel.skipSpecials ? "skip" : "play",
  )
  const [error, setError] = useState<string | null>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  useEffect(() => nameInput.current?.focus(), [])

  const policy = store.policy
  const behaviorOrder = policy.mode === "random-episode" ? "random" : "in order"
  const hasOverrides = !!(channel?.bingeCount || channel?.order || channel?.skipSpecials !== undefined)

  function toggle(imdbId: string, on: boolean) {
    setPickedIds((prev) => (on ? [...prev, imdbId] : prev.filter((id) => id !== imdbId)))
  }

  async function add(imdbId: string) {
    setAdding(true)
    setAddError(null)
    try {
      const { show, shows } = await addToShelf(imdbId)
      onShows(shows)
      setPickedIds((prev) => (prev.includes(show.imdbId) ? prev : [...prev, show.imdbId]))
      search.clear()
    } catch (err) {
      setAddError(err instanceof Error ? err.message : "Could not add show")
    } finally {
      setAdding(false)
    }
  }

  async function submit() {
    const clean = name.trim()
    if (!clean) {
      setError("Give the channel a name.")
      nameInput.current?.focus()
      return
    }
    if (clean.toLowerCase() === EVERYTHING.toLowerCase()) {
      setError(`“${EVERYTHING}” is taken by the channel of all your shows.`)
      return
    }
    setError(null)
    const failed = await onSave({
      name: clean,
      // In shelf order, so the channel lists them as the shelf does.
      showIds: store.shows.filter((s) => picked.has(s.imdbId)).map((s) => s.imdbId),
      bingeCount: binge === "" ? null : Number(binge),
      order: order === "random" || order === "inOrder" ? order : null,
      skipSpecials: specials === "" ? null : specials === "skip",
    })
    if (failed) setError(failed)
    else clearDrafts(draft)
  }

  function cancel() {
    clearDrafts(draft)
    onCancel()
  }

  return (
    <form
      className="space-y-4 rounded-xl border border-[var(--ns-line)] bg-[var(--ns-panel-2)] p-3"
      aria-label={channel ? `Edit ${channel.name}` : "New channel"}
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault()
          cancel()
        }
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor={`${base}-name`}>Name</Label>
        <Input
          id={`${base}-name`}
          ref={nameInput}
          value={name}
          maxLength={MAX_CHANNEL_NAME}
          placeholder="Comfy, Action, Movie night…"
          autoComplete="off"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${base}-error` : undefined}
          onChange={(e) => {
            setName(e.target.value)
            setError(null)
          }}
        />
      </div>

      <fieldset className="min-w-0 space-y-2">
        <legend className="float-left text-sm font-medium leading-6">
          Shows <span className="font-normal text-[var(--ns-muted)]">· {picked.size} picked</span>
        </legend>
        {store.shows.length > 0 ? (
          <div className="flex justify-end gap-1">
            <Button size="xs" variant="ghost" onClick={() => setPickedIds((prev) => [...hiddenPicks(prev), ...visibleIds])}>
              All
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setPickedIds(hiddenPicks)}>
              None
            </Button>
          </div>
        ) : (
          <div className="h-6" aria-hidden />
        )}
        <ShelfSearch
          id={`${base}-search`}
          search={search}
          shows={store.shows}
          pending={adding || paused}
          error={addError}
          onAdd={(imdbId) => void add(imdbId)}
        />
        {store.shows.length === 0 ? (
          <p className="text-xs text-[var(--ns-muted)]">Your shelf is empty. Add shows to it first.</p>
        ) : visible.length === 0 ? (
          <p className="break-words text-xs text-[var(--ns-muted)]">Nothing on your shelf matches “{filter}”.</p>
        ) : (
          <ul className="ns-results clear-both max-h-64 overflow-auto">
            {visible.map((show) => {
              const id = `${base}-show-${show.imdbId}`
              return (
                <li key={show.imdbId}>
                  <label htmlFor={id} className="ns-result-row cursor-pointer">
                    <input
                      id={id}
                      type="checkbox"
                      className="size-4 shrink-0 accent-[var(--ns-hl)]"
                      checked={picked.has(show.imdbId)}
                      onChange={(e) => toggle(show.imdbId, e.target.checked)}
                    />
                    <span className="min-w-0 flex-1 break-words">{show.name}</span>
                    {!show.enabled ? <span className="shrink-0 text-xs text-[var(--ns-muted)]">off</span> : null}
                  </label>
                </li>
              )
            })}
          </ul>
        )}
        <p className="text-xs text-[var(--ns-muted)]">A show still has to be on, on the shelf, to play.</p>
      </fieldset>

      <details className="group" open={hasOverrides || undefined}>
        <summary className="cursor-pointer text-sm font-medium text-[var(--ns-ink)] hover:text-[var(--ns-link)]">
          Channel settings
          <span className="font-normal text-[var(--ns-muted)]"> · a show&apos;s own settings still win</span>
        </summary>
        <div className="mt-3 grid gap-4 sm:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor={`${base}-binge`}>Episodes in a row</Label>
            <select id={`${base}-binge`} className="ns-select" value={binge} onChange={(e) => setBinge(e.target.value)}>
              <option value="">Same as Behavior ({policy.bingeCount})</option>
              {BINGE_CHOICES.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${base}-order`}>Order</Label>
            <select id={`${base}-order`} className="ns-select" value={order} onChange={(e) => setOrder(e.target.value)}>
              <option value="">Same as Behavior ({behaviorOrder})</option>
              <option value="inOrder">In order</option>
              <option value="random">Random</option>
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${base}-specials`}>Specials (season 0)</Label>
            <select
              id={`${base}-specials`}
              className="ns-select"
              value={specials}
              onChange={(e) => setSpecials(e.target.value)}
            >
              <option value="">Same as Behavior ({policy.skipSpecials ? "skip" : "play"})</option>
              <option value="skip">Skip</option>
              <option value="play">Play</option>
            </select>
          </div>
        </div>
      </details>

      {error ? (
        <p id={`${base}-error`} className="text-sm text-[var(--ns-warn)]" role="alert">
          {error}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy || paused}>
          {channel ? "Save channel" : "Make channel"}
        </Button>
        <Button type="button" variant="ghost" disabled={busy} onClick={cancel}>
          Cancel
        </Button>
      </div>
    </form>
  )
}
