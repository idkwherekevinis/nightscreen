import fs from "fs"
import { logEvent } from "@/lib/log"
import { scriptPath } from "@/lib/paths"

/**
 * Opening / ending / recap times from AniSkip (https://api.aniskip.com),
 * looked up by MyAnimeList id and the episode's number in that entry
 * (see lookupAnimeIds in anime-ids.ts).
 */

export type SkipKind = "op" | "ed" | "recap"
export type SkipTime = { kind: SkipKind; start: number; end: number }
export type SkipMode = "off" | "button" | "auto"

const API = "https://api.aniskip.com/v2/skip-times"
const TYPES = ["op", "ed", "recap", "mixed-op", "mixed-ed"]
const DEFAULT_TIMEOUT_MS = 8_000
const CACHE_MAX = 200
const CACHE_TTL_MS = 24 * 60 * 60_000
/** A failed request is not retried for this long. */
const FAILURE_TTL_MS = 10 * 60_000
/** Longer than any real opening, ending or recap. */
const MAX_RANGE_SEC = 600
/** Submissions timed against a cut this much longer or shorter are not used. */
const LENGTH_TOLERANCE_SEC = 90
export const MAX_SKIP_RANGES = 6
export const SKIP_SCRIPT = "mpv-skip.lua"

type CacheEntry = { at: number; ttl: number; skips: SkipTime[] }
type State = {
  cache: Map<string, CacheEntry>
  inflight: Map<string, Promise<SkipTime[]>>
  now: () => number
  timeoutMs: number
}

const globalForSkip = globalThis as typeof globalThis & { __nightscreenAniSkip?: State }

function freshState(): State {
  return { cache: new Map(), inflight: new Map(), now: Date.now, timeoutMs: DEFAULT_TIMEOUT_MS }
}

function state(): State {
  if (!globalForSkip.__nightscreenAniSkip) globalForSkip.__nightscreenAniSkip = freshState()
  return globalForSkip.__nightscreenAniSkip
}

function kindOf(type: unknown): SkipKind | null {
  if (type === "op" || type === "mixed-op") return "op"
  if (type === "ed" || type === "mixed-ed") return "ed"
  if (type === "recap") return "recap"
  return null
}

function validRange(start: unknown, end: unknown, lengthSec?: number): boolean {
  if (typeof start !== "number" || typeof end !== "number") return false
  if (!Number.isFinite(start) || !Number.isFinite(end)) return false
  if (start < 0 || end <= start || end - start > MAX_RANGE_SEC) return false
  return !(lengthSec && end > lengthSec + 1)
}

/** Valid ranges sorted by start, overlaps dropped, at most MAX_SKIP_RANGES. */
export function cleanSkipTimes(skips: SkipTime[], lengthSec?: number): SkipTime[] {
  const out: SkipTime[] = []
  for (const s of Array.isArray(skips) ? skips : []) {
    if (!kindOf(s?.kind) || !validRange(s.start, s.end, lengthSec)) continue
    out.push({ kind: s.kind, start: s.start, end: s.end })
  }
  out.sort((a, b) => a.start - b.start)
  const kept: SkipTime[] = []
  for (const s of out) {
    const prev = kept[kept.length - 1]
    if (prev && s.start < prev.end) continue
    kept.push(s)
  }
  return kept.slice(0, MAX_SKIP_RANGES)
}

/** Skip times from an AniSkip v2 response body. */
export function parseAniSkip(body: unknown, lengthSec?: number): SkipTime[] {
  const results = (body as { found?: unknown; results?: unknown })?.results
  if (!Array.isArray(results)) return []
  const skips: SkipTime[] = []
  const kinds = new Set<SkipKind>()
  for (const r of results) {
    const kind = kindOf(r?.skipType)
    // AniSkip lists the best-voted submission first; keep one of each kind.
    if (!kind || kinds.has(kind) || !validRange(r?.interval?.startTime, r?.interval?.endTime, lengthSec)) continue
    const submitted = r?.episodeLength
    if (
      lengthSec &&
      typeof submitted === "number" &&
      submitted > 0 &&
      Math.abs(submitted - lengthSec) > LENGTH_TOLERANCE_SEC
    ) {
      continue
    }
    kinds.add(kind)
    skips.push({ kind, start: r.interval.startTime, end: r.interval.endTime })
  }
  return cleanSkipTimes(skips, lengthSec)
}

function remember(key: string, skips: SkipTime[], ttl: number): void {
  const { cache } = state()
  cache.delete(key)
  cache.set(key, { at: state().now(), ttl, skips })
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string)
}

async function request(malId: number, episode: number, lengthSec: number | undefined, key: string): Promise<SkipTime[]> {
  const s = state()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), s.timeoutMs)
  const query = TYPES.map((t) => `types[]=${t}`).join("&")
  const url = `${API}/${malId}/${episode}?${query}&episodeLength=${lengthSec ? Math.round(lengthSec) : 0}`
  try {
    const res = await fetch(url, { signal: controller.signal, headers: { accept: "application/json" }, cache: "no-store" })
    // 404 is AniSkip's answer for "no times submitted".
    if (res.status === 404) {
      remember(key, [], CACHE_TTL_MS)
      return []
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const skips = parseAniSkip(await res.json(), lengthSec)
    remember(key, skips, CACHE_TTL_MS)
    return skips
  } catch (err) {
    logEvent("aniskip", "skip times unavailable", {
      malId,
      episode,
      error: controller.signal.aborted ? "timed out" : String(err),
    })
    remember(key, [], FAILURE_TTL_MS)
    return []
  } finally {
    clearTimeout(timer)
  }
}

/** Opening, ending and recap ranges in seconds, earliest first. Never throws; [] when unknown. */
export async function getSkipTimes(
  malId: number,
  episode: number,
  episodeLengthSec?: number,
): Promise<SkipTime[]> {
  try {
    if (!Number.isInteger(malId) || malId <= 0 || !Number.isInteger(episode) || episode <= 0) return []
    const lengthSec =
      typeof episodeLengthSec === "number" && Number.isFinite(episodeLengthSec) && episodeLengthSec > 0
        ? episodeLengthSec
        : undefined
    const key = `${malId}:${episode}:${lengthSec ? Math.round(lengthSec) : 0}`
    const s = state()
    const hit = s.cache.get(key)
    if (hit && s.now() - hit.at < hit.ttl) {
      s.cache.delete(key) // most recently used goes last
      s.cache.set(key, hit)
      return hit.skips.map((x) => ({ ...x }))
    }
    let pending = s.inflight.get(key)
    if (!pending) {
      pending = request(malId, episode, lengthSec, key).finally(() => s.inflight.delete(key))
      s.inflight.set(key, pending)
    }
    return (await pending).map((x) => ({ ...x }))
  } catch {
    return []
  }
}

const TITLES: Record<SkipKind, string> = { op: "Opening", ed: "Ending", recap: "Recap" }

function ms(sec: number): number {
  return Math.round(sec * 1000)
}

/**
 * An ffmetadata chapters file (mpv --chapters-file) with Opening / Ending /
 * Recap chapters and "Episode" chapters between them. "" when there is
 * nothing to mark. Without a duration the last chapter ends with the last range.
 */
export function skipTimesToChapters(skips: SkipTime[], durationSec?: number): string {
  const duration =
    typeof durationSec === "number" && Number.isFinite(durationSec) && durationSec > 0 ? durationSec : undefined
  const ranges = cleanSkipTimes(skips, duration)
  if (!ranges.length) return ""
  const chapters: Array<{ start: number; end: number; title: string }> = []
  let at = 0
  for (const r of ranges) {
    if (ms(r.start) > ms(at)) chapters.push({ start: at, end: r.start, title: "Episode" })
    chapters.push({ start: r.start, end: r.end, title: TITLES[r.kind] })
    at = r.end
  }
  if (duration && ms(duration) > ms(at)) chapters.push({ start: at, end: duration, title: "Episode" })
  const lines = [";FFMETADATA1"]
  for (const c of chapters) {
    lines.push("", "[CHAPTER]", "TIMEBASE=1/1000", `START=${ms(c.start)}`, `END=${ms(c.end)}`, `title=${c.title}`)
  }
  return `${lines.join("\n")}\n`
}

function num(sec: number): string {
  return String(Math.round(sec * 10) / 10)
}

/**
 * The value for the nightscreen-skip-times script option, e.g.
 * "op:85.2-175.1+ed:1290-1380". Ranges are joined with "+" rather than ","
 * because mpv splits --script-opts at commas. "" when there are none.
 */
export function skipTimesToScriptOpts(skips: SkipTime[]): string {
  return cleanSkipTimes(skips)
    .map((s) => `${s.kind}:${num(s.start)}-${num(s.end)}`)
    .join("+")
}

/**
 * mpv arguments that load scripts/mpv-skip.lua with these ranges. Uses
 * --script-opts-append so the options set by playback-prefs (--script-opts=)
 * are kept. [] when skipping is off, there is nothing to skip or the script
 * is missing.
 */
export function mpvSkipArgs(skips: SkipTime[], mode: SkipMode): string[] {
  if (mode !== "button" && mode !== "auto") return []
  const value = skipTimesToScriptOpts(skips)
  if (!value) return []
  const script = scriptPath(SKIP_SCRIPT)
  if (!fs.existsSync(script)) return []
  return [
    `--script=${script}`,
    `--script-opts-append=nightscreen-skip-times=${value}`,
    `--script-opts-append=nightscreen-skip-auto=${mode === "auto" ? "yes" : "no"}`,
  ]
}

/** For tests only. */
export const __aniskipTesting = {
  reset(): void {
    globalForSkip.__nightscreenAniSkip = freshState()
  },
  setNow(now: () => number): void {
    state().now = now
  },
  setTimeoutMs(ms: number): void {
    state().timeoutMs = ms
  },
  cacheSize(): number {
    return state().cache.size
  },
}
