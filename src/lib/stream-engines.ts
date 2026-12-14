import { logEvent } from "@/lib/log"

/**
 * Torrents this server asked Stremio's streaming server to open. Each one
 * stays loaded there (peers, buffers) until someone removes it, so hours of
 * TV mode would pile up dozens of them and the server eventually runs out of
 * memory and crashes. Nightscreen keeps only the few most recent ones (the
 * episode on now, a prepared next one and a spare) and removes the rest.
 * Only torrents Nightscreen opened are touched, never ones the Stremio app
 * opened for itself.
 */
export const KEEP_ENGINES = 3
const REMOVE_TIMEOUT_MS = 5_000

const globalForEngines = globalThis as typeof globalThis & {
  __nightscreenEngines?: string[]
  /** The torrent mpv is playing now: never removed while it plays. */
  __nightscreenPlayingEngine?: string | null
  /** Torrents that stalled (no picture), with when; not picked again for a while. */
  __nightscreenDeadEngines?: Map<string, number>
}

/** How long a torrent that stalled stays out of the running. */
export const DEAD_FOR_MS = 6 * 60 * 60_000

/** A torrent whose create timed out this many times is treated as stalled. */
export const CREATE_TIMEOUTS_TO_DEAD = 2
/** This many timed-out creates in a row, any torrents, means the server is struggling, not the torrents. */
export const BUSY_AFTER_TIMEOUTS = 3

type CreateHealth = { streak: number; perHash: Map<string, number> }

function createHealth(): CreateHealth {
  const g = globalThis as typeof globalThis & { __nightscreenCreateHealth?: CreateHealth }
  if (!g.__nightscreenCreateHealth) g.__nightscreenCreateHealth = { streak: 0, perHash: new Map() }
  return g.__nightscreenCreateHealth
}

/**
 * The streaming server didn't open this torrent in time. Once can be the
 * server being busy (hours of TV mode leave it holding gigabytes), so the
 * torrent only counts as stalled when it times out again.
 */
export function noteCreateTimeout(infoHash: string): void {
  const hash = infoHash.toLowerCase()
  const health = createHealth()
  health.streak += 1
  const count = (health.perHash.get(hash) ?? 0) + 1
  health.perHash.set(hash, count)
  if (count >= CREATE_TIMEOUTS_TO_DEAD) {
    health.perHash.delete(hash)
    markDead(hash)
  }
}

/** The streaming server opened a torrent: whatever slowed it down has passed. */
export function noteCreateOk(infoHash: string): void {
  const health = createHealth()
  health.streak = 0
  health.perHash.delete(infoHash.toLowerCase())
}

/** Several creates in a row timed out: the server, not the torrents, is the problem. */
export function serverLooksBusy(): boolean {
  return createHealth().streak >= BUSY_AFTER_TIMEOUTS
}

/** Give the server a fresh chance (after a wait, or once it restarted). */
export function resetServerBusy(): void {
  createHealth().streak = 0
}

function dead(): Map<string, number> {
  if (!globalForEngines.__nightscreenDeadEngines) globalForEngines.__nightscreenDeadEngines = new Map()
  return globalForEngines.__nightscreenDeadEngines
}

/**
 * Don't pick this torrent again for DEAD_FOR_MS. One torrent can hold a whole
 * season or series (a pack), so this keeps the other episodes off it too.
 */
export function markDead(infoHash: string, now = Date.now()): void {
  dead().set(infoHash.toLowerCase(), now)
}

export function isDead(infoHash: string | undefined | null, now = Date.now()): boolean {
  if (!infoHash) return false
  const hash = infoHash.toLowerCase()
  const at = dead().get(hash)
  if (at === undefined) return false
  if (now - at > DEAD_FOR_MS) {
    dead().delete(hash)
    return false
  }
  return true
}

/** The torrent mpv was told to play last, if it was one. */
export function playingEngine(): string | null {
  return globalForEngines.__nightscreenPlayingEngine ?? null
}

/** The infoHash in a streaming-server URL (`<server>/<infoHash>/<fileIdx>`), if any. */
export function engineOf(server: string, playUrl: string): string | null {
  if (!playUrl.startsWith(`${server}/`)) return null
  const hash = playUrl.slice(server.length + 1).split("/")[0] ?? ""
  return /^[a-f0-9]{40}$/i.test(hash) ? hash.toLowerCase() : null
}

/** mpv is about to play this URL; its torrent (if it is one) stays loaded. */
export function pinPlaying(server: string, playUrl: string | null): void {
  globalForEngines.__nightscreenPlayingEngine = playUrl ? engineOf(server, playUrl) : null
}

/** Most recent first. */
function engines(): string[] {
  if (!globalForEngines.__nightscreenEngines) globalForEngines.__nightscreenEngines = []
  return globalForEngines.__nightscreenEngines
}

export function trackedEngines(): string[] {
  return [...engines()]
}

async function removeEngine(server: string, infoHash: string): Promise<void> {
  try {
    await fetch(`${server}/${infoHash}/remove`, {
      cache: "no-store",
      signal: AbortSignal.timeout(REMOVE_TIMEOUT_MS),
    })
  } catch (err) {
    // The server may be gone already, which frees it just the same.
    logEvent("play", "couldn't remove torrent from streaming server", { error: String(err) })
  }
}

/**
 * Note a torrent that was just opened (or reused) and remove the oldest ones
 * beyond KEEP_ENGINES. Never throws; removal runs in the background.
 */
export function noteEngine(server: string, infoHash: string): Promise<void> {
  const hash = infoHash.toLowerCase()
  const list = engines()
  const at = list.indexOf(hash)
  if (at >= 0) list.splice(at, 1)
  list.unshift(hash)
  const playing = globalForEngines.__nightscreenPlayingEngine
  const stale = list.splice(KEEP_ENGINES).filter((h) => {
    if (h !== playing) return true
    list.push(h)
    return false
  })
  if (stale.length === 0) return Promise.resolve()
  logEvent("play", "freeing old torrents on the streaming server", { count: stale.length })
  return Promise.all(stale.map((h) => removeEngine(server, h))).then(() => undefined)
}

/** Remove every torrent Nightscreen opened (TV mode stopped). Never throws. */
export function releaseEngines(server: string, keep: string[] = []): Promise<void> {
  globalForEngines.__nightscreenPlayingEngine = null
  const keepSet = new Set(keep.map((h) => h.toLowerCase()))
  const list = engines()
  const drop = list.filter((h) => !keepSet.has(h))
  globalForEngines.__nightscreenEngines = list.filter((h) => keepSet.has(h))
  return Promise.all(drop.map((h) => removeEngine(server, h))).then(() => undefined)
}

/** The streaming server restarted: whatever it had loaded is gone. */
export function forgetEngines(): void {
  resetServerBusy()
  createHealth().perHash.clear()
  globalForEngines.__nightscreenEngines = []
  globalForEngines.__nightscreenPlayingEngine = null
}
