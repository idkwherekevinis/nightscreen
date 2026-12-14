import { MAX_BINGE, MIN_BINGE } from "@/lib/show-settings"
import type { AllowlistedShow, AppStore, Channel, EpisodeOrder, PlaybackPolicy } from "@/lib/types"

/**
 * Channels: named selections of shows from the one shelf ("Comfy", "Action",
 * "Movie night"), each with optional overrides of Behavior. The implicit
 * "Everything" channel is every show that is on, with Behavior as it is:
 * exactly how Nightscreen picked before channels.
 *
 * Pure functions only, so the panel, the API and the orchestrator agree.
 */

export const MAX_CHANNELS = 20
export const MAX_CHANNEL_NAME = 40
/** Same cap as the shelf itself. */
export const MAX_CHANNEL_SHOWS = 500
/** The name of the implicit channel; no channel may take it. */
export const EVERYTHING = "Everything"

const CHANNEL_ID = /^[a-z0-9][a-z0-9_-]{0,39}$/i
const SHOW_ID = /^[a-z0-9][a-z0-9:_-]{2,39}$/i
// Control characters (C0, DEL and C1) have no place in a name.
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/

type ChannelStore = Pick<AppStore, "channels" | "runtime">
type ShowRef = Pick<AllowlistedShow, "id" | "imdbId">

/** True when the id could name a channel (safe in a URL and a log line). */
export function isChannelId(value: unknown): value is string {
  return typeof value === "string" && CHANNEL_ID.test(value)
}

/** The channel picks come from now, or null for Everything (also when it was deleted). */
export function activeChannel(store: ChannelStore): Channel | null {
  const id = store.runtime.activeChannelId
  if (!id) return null
  return store.channels?.find((c) => c.id === id) ?? null
}

/** The active channel's id, or null for Everything. */
export function activeChannelKey(store: ChannelStore): string | null {
  return activeChannel(store)?.id ?? null
}

/** What to call a channel in the panel, the remote and the tray. */
export function channelLabel(channel: Pick<Channel, "name"> | null | undefined): string {
  return channel?.name ?? EVERYTHING
}

export function channelHasShow(channel: Pick<Channel, "showIds">, show: ShowRef): boolean {
  return channel.showIds.includes(show.imdbId) || channel.showIds.includes(show.id)
}

/** The shelf as one channel sees it (Everything: the whole shelf). On or off, in shelf order. */
export function showsInChannel<T extends ShowRef>(shows: T[], channel: Channel | null): T[] {
  return channel ? shows.filter((show) => channelHasShow(channel, show)) : shows
}

/** The channels a show is in, for the tags on its shelf row. */
export function channelsForShow(channels: Channel[] | undefined, show: ShowRef): Channel[] {
  return (channels ?? []).filter((channel) => channelHasShow(channel, show))
}

/**
 * Behavior with the channel's overrides on top. A show's own settings are
 * applied after this (effectiveBinge, effectiveOrder), so a show beats its
 * channel and a channel beats Behavior.
 */
export function channelPolicy(policy: PlaybackPolicy, channel: Channel | null): PlaybackPolicy {
  if (!channel) return policy
  const out: PlaybackPolicy = { ...policy }
  if (channel.bingeCount !== undefined) out.bingeCount = channel.bingeCount
  if (channel.order !== undefined) out.mode = channel.order === "random" ? "random-episode" : "continue-then-hop"
  if (channel.skipSpecials !== undefined) out.skipSpecials = channel.skipSpecials
  return out
}

/**
 * The store as the active channel sees it: only its shows, and Behavior with
 * its overrides. Everything else (runtime, progress, history) is the same
 * object, so what a pick changes there lands in the real store.
 */
export function channelView<T extends AppStore>(store: T): T {
  const channel = activeChannel(store)
  if (!channel) return store
  return { ...store, shows: showsInChannel(store.shows, channel), policy: channelPolicy(store.policy, channel) }
}

/** How many shows in the channel are on (Everything: on the whole shelf). */
export function enabledInChannel(store: Pick<AppStore, "shows">, channel: Channel | null): number {
  return showsInChannel(store.shows, channel).filter((show) => show.enabled).length
}

/** The message when a channel has nothing that could play. */
export function emptyChannelMessage(channel: Channel | null): string {
  return channel
    ? `None of the shows in “${channel.name}” is turned on. Add a show to it, or turn one on.`
    : "Turn on at least one show on your shelf first."
}

/** A new id that no channel has yet. */
export function newChannelId(channels: Channel[] | undefined): string {
  const taken = new Set((channels ?? []).map((c) => c.id))
  for (;;) {
    // randomUUID is missing in a browser on plain http; ids are only made on the server.
    const random = globalThis.crypto?.randomUUID?.().slice(0, 8) ?? Math.random().toString(36).slice(2, 10)
    const id = `ch-${random}`
    if (!taken.has(id)) return id
  }
}

/** The name as it is stored: trimmed, inner runs of spaces made one. */
export function cleanChannelName(value: string): string {
  return value.trim().replace(/\s+/g, " ")
}

function sameName(a: string, b: string): boolean {
  return a.localeCompare(b, undefined, { sensitivity: "accent" }) === 0
}

export type ChannelPatch = Partial<{
  name: string
  showIds: string[]
  bingeCount: number | null
  order: EpisodeOrder | null
  skipSpecials: boolean | null
}>

/**
 * Check a channel from a request body. Only keys that are present are
 * returned; null clears an override. Show ids may be a show's id or its IMDb
 * id and are stored as IMDb ids; one that isn't on the shelf is an error.
 * `create` needs a name. `others` are the other channels, for unique names.
 */
export function validateChannelPatch(
  raw: Record<string, unknown>,
  ctx: { shows: ShowRef[]; others: Channel[]; create?: boolean },
): ChannelPatch | { error: string } {
  const out: ChannelPatch = {}
  if ("name" in raw || ctx.create) {
    if (typeof raw.name !== "string") return { error: "name must be text" }
    const name = cleanChannelName(raw.name)
    if (name.length < 1 || name.length > MAX_CHANNEL_NAME) {
      return { error: `name must be 1 to ${MAX_CHANNEL_NAME} characters` }
    }
    if (CONTROL.test(name)) return { error: "name can't hold control characters" }
    if (sameName(name, EVERYTHING)) return { error: `“${EVERYTHING}” is the channel of all your shows; pick another name` }
    const clash = ctx.others.find((c) => sameName(c.name, name))
    if (clash) return { error: `You already have a channel called “${clash.name}”` }
    out.name = name
  }
  if ("showIds" in raw) {
    const value = raw.showIds
    if (!Array.isArray(value) || value.length > MAX_CHANNEL_SHOWS || !value.every((id) => typeof id === "string")) {
      return { error: `showIds must be a list of at most ${MAX_CHANNEL_SHOWS} show ids` }
    }
    const ids: string[] = []
    for (const id of value as string[]) {
      const show = ctx.shows.find((s) => s.imdbId === id || s.id === id)
      if (!show) return { error: `${SHOW_ID.test(id) ? id : "A show"} isn't on your shelf` }
      if (!ids.includes(show.imdbId)) ids.push(show.imdbId)
    }
    out.showIds = ids
  }
  if ("bingeCount" in raw) {
    const value = raw.bingeCount
    if (value === null) out.bingeCount = null
    else if (typeof value === "number" && Number.isInteger(value) && value >= MIN_BINGE && value <= MAX_BINGE) {
      out.bingeCount = value
    } else return { error: `bingeCount must be a whole number from ${MIN_BINGE} to ${MAX_BINGE}, or null` }
  }
  if ("order" in raw) {
    const value = raw.order
    if (value === null || value === "random" || value === "inOrder") out.order = value
    else return { error: 'order must be "random", "inOrder" or null' }
  }
  if ("skipSpecials" in raw) {
    const value = raw.skipSpecials
    if (value === null || typeof value === "boolean") out.skipSpecials = value
    else return { error: "skipSpecials must be true, false or null" }
  }
  return out
}

/** Apply a checked patch. null clears an override, so the channel follows Behavior again. */
export function applyChannelPatch(channel: Channel, patch: ChannelPatch): Channel {
  if (patch.name !== undefined) channel.name = patch.name
  if (patch.showIds !== undefined) channel.showIds = patch.showIds
  for (const key of ["bingeCount", "order", "skipSpecials"] as const) {
    if (patch[key] === undefined) continue
    if (patch[key] === null) delete channel[key]
    else (channel as Record<string, unknown>)[key] = patch[key]
  }
  return channel
}

/**
 * Channels from a stored or imported file. Bad entries and overrides are
 * dropped rather than fatal, names are made unique, and with `shows` given,
 * show ids that aren't on that shelf are dropped (others are kept as they are).
 */
export function parseChannels(raw: unknown, shows?: ShowRef[]): Channel[] {
  if (!Array.isArray(raw)) return []
  const out: Channel[] = []
  for (const item of raw) {
    if (out.length >= MAX_CHANNELS) break
    if (!item || typeof item !== "object" || Array.isArray(item)) continue
    const row = item as Record<string, unknown>
    if (typeof row.name !== "string") continue
    const named = validateChannelPatch({ name: row.name }, { shows: [], others: out, create: true })
    if ("error" in named) continue
    const channel: Channel = {
      id: isChannelId(row.id) && !out.some((c) => c.id === row.id) ? row.id : newChannelId(out),
      name: named.name!,
      showIds: parseShowIds(row.showIds, shows),
    }
    for (const key of ["bingeCount", "order", "skipSpecials"] as const) {
      if (!(key in row) || row[key] === null) continue
      const checked = validateChannelPatch({ [key]: row[key] }, { shows: [], others: [] })
      if (!("error" in checked)) applyChannelPatch(channel, checked)
    }
    out.push(channel)
  }
  return out
}

function parseShowIds(raw: unknown, shows?: ShowRef[]): string[] {
  if (!Array.isArray(raw)) return []
  const ids: string[] = []
  for (const value of raw.slice(0, MAX_CHANNEL_SHOWS)) {
    if (typeof value !== "string" || !SHOW_ID.test(value)) continue
    const id = shows ? shows.find((s) => s.imdbId === value || s.id === value)?.imdbId : value
    if (id && !ids.includes(id)) ids.push(id)
  }
  return ids
}

/**
 * After shows leave the shelf: drop them from every channel, and go back to
 * Everything if the active channel is gone.
 */
export function pruneChannels(store: Pick<AppStore, "channels" | "shows" | "runtime">) {
  if (store.channels) {
    for (const channel of store.channels) {
      channel.showIds = channel.showIds.filter((id) => store.shows.some((s) => s.imdbId === id || s.id === id))
    }
  }
  if (store.runtime.activeChannelId && !activeChannel(store)) store.runtime.activeChannelId = null
}

/**
 * Add imported channels to the ones there are: a channel whose name is taken
 * is skipped, ids are made unique, and the total stays at MAX_CHANNELS.
 */
export function mergeChannels(current: Channel[], incoming: Channel[]): { channels: Channel[]; added: number } {
  const channels = [...current]
  let added = 0
  for (const channel of incoming) {
    if (channels.length >= MAX_CHANNELS) break
    if (channels.some((c) => sameName(c.name, channel.name))) continue
    const id = channels.some((c) => c.id === channel.id) ? newChannelId(channels) : channel.id
    channels.push({ ...channel, id })
    added++
  }
  return { channels, added }
}

/** A short note on what a channel changes from Behavior, e.g. "2 in a row · in order". */
export function describeChannelOverrides(channel: Channel): string {
  const parts: string[] = []
  if (channel.bingeCount !== undefined) parts.push(`${channel.bingeCount} in a row`)
  if (channel.order) parts.push(channel.order === "inOrder" ? "in order" : "random")
  if (channel.skipSpecials !== undefined) parts.push(channel.skipSpecials ? "no specials" : "with specials")
  return parts.join(" · ")
}
