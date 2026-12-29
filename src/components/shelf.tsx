"use client"

import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react"
import { SlidersHorizontal, Star, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { usePaused } from "@/components/session"
import { PosterArt } from "@/components/poster-art"
import { ShowSettings } from "@/components/show-settings"
import { channelHasShow, channelsForShow } from "@/lib/channels"
import { enter, glide, useOnChange } from "@/lib/motion"
import type { SettingsPatch } from "@/lib/show-settings"
import type { AllowlistedShow, AppStore, Channel, PlaybackPolicy } from "@/lib/types"

/**
 * The shelf as a row of posters. Arrow keys (or a remote) move focus along
 * the row: the focused poster rises and gets the yellow ring, the rest step
 * back, and the row slides to keep it in view. The focused title's controls
 * sit under the row.
 */
export function Shelf({
  store,
  channel,
  onPatch,
  onRemove,
  onError,
}: {
  store: AppStore
  channel: Channel | null
  onPatch: (id: string, patch: Partial<AllowlistedShow> | SettingsPatch) => Promise<void>
  onRemove: (id: string) => Promise<void>
  onError: (err: Error) => void
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const scroller = useRef<HTMLDivElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const detail = useRef<HTMLDivElement>(null)
  const items = useRef<(HTMLButtonElement | null)[]>([])

  const selected = store.shows.find((s) => s.id === selectedId)
  useOnChange(selected?.id ?? "", () => enter(detail.current, { y: 6, duration: 300 }))

  useLayoutEffect(() => {
    const view = scroller.current
    if (!view) return
    const syncMore = () => {
      view.toggleAttribute("data-more", view.scrollLeft + view.clientWidth < view.scrollWidth - 1)
    }
    syncMore()
    view.addEventListener("scroll", syncMore, { passive: true })
    const observer = new ResizeObserver(syncMore)
    observer.observe(view)
    if (track.current) observer.observe(track.current)
    return () => {
      view.removeEventListener("scroll", syncMore)
      observer.disconnect()
    }
  }, [store.shows.length])

  /** Bring a poster to the middle of the row; the row glides there. */
  function reveal(el: HTMLElement) {
    const view = scroller.current
    const row = track.current
    if (!view || !row) return
    const before = row.getBoundingClientRect().left
    view.scrollLeft = el.offsetLeft - (view.clientWidth - el.offsetWidth) / 2
    glide(row, before - row.getBoundingClientRect().left)
  }

  function select(show: AllowlistedShow, el: HTMLElement) {
    if (show.id !== selectedId) setSettingsOpen(false)
    setSelectedId(show.id)
    reveal(el)
  }

  function onKey(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = store.shows.length - 1
    const next =
      e.key === "ArrowRight" ? Math.min(index + 1, last)
      : e.key === "ArrowLeft" ? Math.max(index - 1, 0)
      : e.key === "Home" ? 0
      : e.key === "End" ? last
      : null
    if (next === null) return
    e.preventDefault()
    items.current[next]?.focus({ preventScroll: true })
  }

  if (store.shows.length === 0) {
    return (
      <p className="mt-3 text-sm text-[var(--ns-muted)]">
        Your shelf is empty. Use Add titles to search or browse.
      </p>
    )
  }

  const tabStop = Math.max(0, store.shows.findIndex((s) => s.id === selectedId))

  return (
    <div>
      <div ref={scroller} className="ns-shelf">
        <div ref={track} className="ns-track" role="list" aria-label="Your shelf">
          {store.shows.map((show, index) => {
            const out = !show.enabled || (!!channel && !channelHasShow(channel, show))
            return (
              <div key={show.id} role="listitem" className="flex-none">
                <button
                  ref={(el) => {
                    items.current[index] = el
                  }}
                  type="button"
                  className="ns-item"
                  data-off={out}
                  aria-current={show.id === selectedId}
                  tabIndex={index === tabStop ? 0 : -1}
                  title={show.name}
                  onFocus={(e) => select(show, e.currentTarget)}
                  onClick={(e) => select(show, e.currentTarget)}
                  onKeyDown={(e) => onKey(e, index)}
                >
                  <span className="ns-frame">
                    <span className="ns-poster absolute inset-0">
                      <PosterArt src={show.poster} name={show.name} sizes="152px" textClass="text-4xl" />
                    </span>
                  </span>
                  <span className="ns-item-name block">{show.name}</span>
                </button>
              </div>
            )
          })}
        </div>
      </div>

      <div ref={detail} aria-live="polite" className="mx-auto max-w-3xl text-center">
        {selected ? (
          <ShowControls
            key={selected.id}
            show={selected}
            store={store}
            channel={channel}
            settingsOpen={settingsOpen}
            onToggleSettings={() => setSettingsOpen((open) => !open)}
            onPatch={onPatch}
            onRemove={async (id) => {
              setSelectedId(null)
              await onRemove(id)
            }}
            onError={onError}
          />
        ) : null}
      </div>
    </div>
  )
}

function ShowControls({
  show,
  store,
  channel,
  settingsOpen,
  onToggleSettings,
  onPatch,
  onRemove,
  onError,
}: {
  show: AllowlistedShow
  store: AppStore
  channel: Channel | null
  settingsOpen: boolean
  onToggleSettings: () => void
  onPatch: (id: string, patch: Partial<AllowlistedShow> | SettingsPatch) => Promise<void>
  onRemove: (id: string) => Promise<void>
  onError: (err: Error) => void
}) {
  const paused = usePaused()
  const favorite = show.weight > 1
  const settingsId = `show-settings-${show.id}`
  const tags = channelsForShow(store.channels, show)
  const policy: PlaybackPolicy = store.policy
  return (
    <div className="space-y-3 pt-3">
      <div>
        <p className="ns-title" title={`IMDb ${show.imdbId}`}>{show.name}</p>
        <p className="text-sm text-[var(--ns-muted)]">
          {show.kind === "movie" ? "Film" : `${show.episodeCount} episode${show.episodeCount === 1 ? "" : "s"}`}
          {favorite ? " · favorite" : ""}
          {describeShowSettings(show)}
        </p>
        {tags.length > 0 ? (
          <ul className="mt-2 flex flex-wrap justify-center gap-1" aria-label="Channels">
            {tags.map((tag) => (
              <li key={tag.id} className={`ns-tag ${tag.id === channel?.id ? "ns-tag-on" : ""}`} title={tag.name}>
                {tag.name}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      <div className="flex items-center justify-center gap-2 sm:gap-4">
        <Button
          size="icon"
          variant="ghost"
          aria-expanded={settingsOpen}
          aria-controls={settingsOpen ? settingsId : undefined}
          aria-label={`Settings for ${show.name}`}
          title="Seasons, order, episodes in a row"
          onClick={onToggleSettings}
        >
          <SlidersHorizontal className={settingsOpen ? "text-[var(--ns-link)]" : undefined} />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          aria-pressed={favorite}
          disabled={paused}
          aria-label={`Favorite ${show.name}`}
          title={favorite ? "Favorite: plays about 3× as often" : "Play more often"}
          onClick={() => {
            void onPatch(show.id, { weight: favorite ? 1 : 3 }).catch(onError)
          }}
        >
          <Star className={favorite ? "fill-[var(--ns-star)] text-[var(--ns-star)]" : "text-[var(--ns-muted)]"} />
        </Button>
        <Switch
          checked={show.enabled}
          disabled={paused}
          onCheckedChange={(enabled) => {
            void onPatch(show.id, { enabled }).catch(onError)
          }}
          aria-label={`Play ${show.name}`}
        />
        <Button
          size="icon"
          variant="ghost"
          aria-label={`Remove ${show.name}`}
          disabled={paused}
          onClick={() => {
            void onRemove(show.id).catch(onError)
          }}
        >
          <Trash2 />
        </Button>
      </div>
      {settingsOpen ? (
        <div className="text-left">
          <ShowSettings
            id={settingsId}
            show={show}
            policy={policy}
            onPatch={(patch) => onPatch(show.id, patch)}
            onError={onError}
          />
        </div>
      ) : null}
    </div>
  )
}

/** A short note under a title when the show has its own settings. */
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
