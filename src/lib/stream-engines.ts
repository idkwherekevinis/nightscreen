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
  globalForEngines.__nightscreenEngines = []
  globalForEngines.__nightscreenPlayingEngine = null
}
