import type { BrowserErrorCode, PlaybackStatus, StreamReportRequest } from "@/lib/local-api-contract"

export const SERVER = "Peak"

/** A phone that slept this long can no longer be sure it still holds playback. */
export const STALE_AFTER_MS = 35_000
export const FAILS_BEFORE_LOST = 2

export type FailureCode = BrowserErrorCode | "media_error"
export type StreamMode = "direct" | "hls"

type Starting = {
  kind: "starting"
  /** The server already says target "browser" for us (episode change, audio restart, retry). */
  held: boolean
  /** Our take was answered. Status that arrives before it may be stale. */
  acked: boolean
  launchId: string | null
  /** The launch being moved past while waiting for the next one. */
  after: string | null
  mode: StreamMode | null
  /** The probe (or audio restart) for this launch has answered. */
  prepared: boolean
  startAtSec: number | null
  /** The browser refused to autoplay. */
  blocked: boolean
}

export type Session =
  | { kind: "none" }
  | Starting
  | { kind: "watching"; launchId: string; confirmed: boolean }
  | { kind: "failed"; held: boolean; launchId: string | null; code: FailureCode }

export type Model = {
  link: "connecting" | "ok" | "lost"
  misses: number
  server: PlaybackStatus | null
  session: Session
}

export type Event =
  | {
      type: "status"
      status: PlaybackStatus
      /** Our own device label. */
      device: string
      /** Whether TV mode runs, when known. */
      running: boolean | null
      sinceLastBeatMs: number
    }
  | { type: "poll_failed" }
  | { type: "take"; launchId: string | null }
  | { type: "acked"; status: PlaybackStatus; startAtSec?: number | null }
  | { type: "prepared"; launchId: string; mode: StreamMode; startAtSec: number }
  | { type: "restarting"; startAtSec: number }
  | { type: "blocked" }
  | { type: "playing" }
  | { type: "failed"; code: FailureCode }
  | { type: "waiting_for_launch" }
  | { type: "released" }

export const initialModel: Model = { link: "connecting", misses: 0, server: null, session: { kind: "none" } }

const NONE: Session = { kind: "none" }

function starting(fields: Partial<Starting>): Starting {
  return {
    kind: "starting",
    held: false,
    acked: false,
    launchId: null,
    after: null,
    mode: null,
    prepared: false,
    startAtSec: null,
    blocked: false,
    ...fields,
  }
}

function holds(session: Session): boolean {
  if (session.kind === "watching") return session.confirmed
  return session.kind !== "none" && session.held
}

function follow(session: Session, event: Extract<Event, { type: "status" }>): Session {
  const { status, device, running, sinceLastBeatMs } = event
  if (session.kind === "none") return session
  if (session.kind === "starting" && !session.acked) return session

  if (status.target === "browser" && status.device !== device) return NONE

  if (status.target === "mpv") {
    if (holds(session)) return NONE
    // No `browser` means no takeover is pending. While a probe is out, that is
    // also how its failure looks, and the probe's own answer says why.
    if (!status.browser && (session.kind === "watching" || (session.kind === "starting" && session.prepared))) {
      return NONE
    }
  }

  if (
    session.kind === "starting" &&
    session.prepared &&
    status.browser?.phase === "failed" &&
    status.launchId === session.launchId
  ) {
    return {
      kind: "failed",
      held: session.held,
      launchId: session.launchId,
      code: status.browser.error?.code ?? "probe_failed",
    }
  }

  const held = session.kind === "watching" || session.held
  const hadLaunch = session.launchId !== null || (session.kind === "starting" && session.after !== null)
  if (held && hadLaunch && !status.launchId && running === false) return NONE

  const after = session.kind === "starting" ? session.after : null
  if (status.launchId && status.launchId !== session.launchId && status.launchId !== after) {
    if (session.kind === "failed" && !session.held) return session
    return starting({
      held: status.target === "browser",
      acked: true,
      launchId: status.launchId,
      startAtSec: status.startAtSec ?? null,
    })
  }

  if (session.kind === "starting" && !session.prepared && status.launchId === session.launchId) {
    const mode = status.browser?.mode ?? session.mode
    return mode === session.mode ? session : { ...session, mode }
  }

  if (session.kind === "watching" && status.browser && status.launchId === session.launchId) {
    const { phase, idle } = status.browser
    // Somebody else is heartbeating with our device label.
    if (session.confirmed && phase === "ready" && !idle && sinceLastBeatMs > STALE_AFTER_MS) return NONE
    if (session.confirmed && phase === "preparing") return NONE
    if (!session.confirmed && phase === "ready") return { ...session, confirmed: true }
  }

  return session
}

function transition(model: Model, event: Exclude<Event, { type: "status" | "poll_failed" | "acked" }>): Session {
  const { session } = model
  const serverHeld = model.server?.target === "browser"
  switch (event.type) {
    case "take":
      return starting({ launchId: event.launchId })
    case "prepared":
      if (session.kind !== "starting" || session.launchId !== event.launchId) return session
      return { ...session, prepared: true, mode: event.mode, startAtSec: event.startAtSec }
    case "restarting":
      if (session.kind !== "watching" && session.kind !== "starting") return session
      return starting({
        held: session.kind === "watching" ? serverHeld : session.held,
        acked: true,
        launchId: session.launchId,
        mode: "hls",
        startAtSec: event.startAtSec,
      })
    case "blocked":
      return session.kind === "starting" ? { ...session, blocked: true } : session
    case "playing":
      if (session.kind !== "starting" || !session.prepared || !session.launchId) return session
      return { kind: "watching", launchId: session.launchId, confirmed: false }
    case "failed":
      if (session.kind !== "starting" && session.kind !== "watching") return session
      return {
        kind: "failed",
        held: session.kind === "watching" ? serverHeld : session.held,
        launchId: session.launchId,
        code: event.code,
      }
    case "waiting_for_launch":
      if (session.kind === "none") return session
      return starting({
        held: session.kind === "watching" ? serverHeld : session.held,
        acked: true,
        after: session.launchId ?? (session.kind === "starting" ? session.after : null),
      })
    case "released":
      return NONE
    default: {
      const _exhaustive: never = event
      return _exhaustive
    }
  }
}

export function reduce(model: Model, event: Event): Model {
  switch (event.type) {
    case "status":
      return { link: "ok", misses: 0, server: event.status, session: follow(model.session, event) }
    case "poll_failed": {
      const misses = model.misses + 1
      return { ...model, misses, link: misses >= FAILS_BEFORE_LOST ? "lost" : model.link }
    }
    case "acked": {
      const server = event.status
      const session = model.session
      return {
        link: "ok",
        misses: 0,
        server,
        session:
          session.kind === "starting"
            ? {
                ...session,
                acked: true,
                held: server.target === "browser",
                launchId: server.launchId ?? null,
                startAtSec: event.startAtSec ?? server.startAtSec ?? null,
              }
            : session,
      }
    }
    default:
      return { ...model, session: transition(model, event) }
  }
}

export type View =
  | { kind: "connecting" | "offline" | "idle" | "prompt" | "starting" | "watching" | "failed" }
  | { kind: "elsewhere"; device: string | undefined }

export function viewOf(model: Model, now: { running: boolean; hasEpisode: boolean }): View {
  if (model.link === "lost") return { kind: "offline" }
  const { session, server } = model
  if (session.kind !== "none") return { kind: session.kind }
  if (!server) return { kind: "connecting" }
  if (server.target === "browser" && server.launchId) return { kind: "elsewhere", device: server.device }
  return { kind: now.running && now.hasEpisode ? "prompt" : "idle" }
}

export type VideoSnapshot = {
  position: number
  duration: number | null
  paused: boolean
  waiting: boolean
  volume: number
}

/**
 * What to tell the server now, or null. While starting the position is where
 * playback will begin: the server saves whatever was reported last.
 */
export function heartbeatFor(session: Session, video: VideoSnapshot): StreamReportRequest | null {
  const base = { action: "heartbeat", volume: Math.round(video.volume) } as const
  const duration = video.duration !== null && video.duration > 0 ? { duration: video.duration } : {}
  if (session.kind === "starting") {
    if (!session.launchId || session.startAtSec === null) return null
    return { ...base, ...duration, launchId: session.launchId, position: session.startAtSec, paused: false, buffering: true }
  }
  if (session.kind !== "watching") return null
  return {
    ...base,
    ...duration,
    launchId: session.launchId,
    position: video.position,
    paused: video.paused,
    buffering: video.waiting && !video.paused,
  }
}

const DEVICE_NAMES: Record<string, string> = {
  iphone: "iPhone",
  ipad: "iPad",
  mac: "Mac",
  android: "Android",
  windows: "Windows PC",
  linux: "Linux",
}

export function deviceName(device: string | undefined): string {
  if (!device) return "another device"
  return DEVICE_NAMES[device] ?? device
}

/** The label this browser takes playback with. */
export function ownDevice(userAgent: string, maxTouchPoints: number): string {
  const ua = userAgent.toLowerCase()
  if (ua.includes("iphone")) return "iphone"
  // iPadOS asks for desktop sites as a Mac.
  if (ua.includes("ipad") || (ua.includes("macintosh") && maxTouchPoints > 1)) return "ipad"
  if (ua.includes("android")) return "android"
  if (ua.includes("mac os") || ua.includes("macintosh")) return "mac"
  if (ua.includes("windows")) return "windows"
  if (ua.includes("linux")) return "linux"
  return "browser"
}

const CANT_CONVERT = `${SERVER} couldn’t convert this video format for your browser.`
const CHANGED = "The episode changed before it could start here."

const LEADS: Record<FailureCode, string> = {
  hls_failed: CANT_CONVERT,
  unsupported: CANT_CONVERT,
  media_error: CANT_CONVERT,
  probe_failed: `${SERVER} couldn’t read this video.`,
  stream_server_down: `${SERVER}’s streaming server isn’t answering.`,
  prepare_timeout: `${SERVER} took too long to get this episode ready.`,
  no_launch: CHANGED,
  stale_launch: CHANGED,
}

export function failureLead(code: FailureCode, next: { name: string; label: string } | undefined): string {
  const lead = LEADS[code]
  return next ? `${lead} The next episode in your lineup is ${next.name}, ${next.label}.` : lead
}
