import { randomUUID } from "crypto"
import fs from "fs"
import net from "net"
import path from "path"
import { episodeCode } from "@/lib/labels"
import { logEvent } from "@/lib/log"

/**
 * Discord Rich Presence: "Watching <show> · S1E4 · Episode title" on the
 * user's Discord profile while TV mode plays. Opt-in and off by default.
 *
 * No Discord application id is bundled. To turn this on, the owner registers
 * an application at https://discord.com/developers/applications (its name is
 * what Discord shows, e.g. "Nightscreen") and sets its Application ID:
 *
 *   NIGHTSCREEN_DISCORD_CLIENT_ID   the application id (a number). Unset: off.
 *   NIGHTSCREEN_DISCORD_IMAGE_KEY   optional; the name of an image uploaded
 *                                   under the application's Rich Presence
 *                                   assets, shown as the large image.
 *
 * It talks to the desktop Discord app over its local IPC socket (named pipe on
 * Windows) with the RPC protocol implemented here on node:net: frames of int32
 * LE opcode, int32 LE length, then a JSON payload. Nothing goes over the
 * network from Nightscreen itself.
 *
 * Everything is fire and forget: setPresence() and stopPresence() return at
 * once, never throw, and do nothing when Discord isn't running (they retry at
 * most once a minute). One connection is kept on globalThis, so the copies of
 * this module that Next.js may load share it.
 */

export type PresenceInput = {
  show: string
  season?: number
  episode?: number
  /** Episode title. */
  title?: string
  /** Epoch milliseconds when playback started (Discord shows elapsed time). */
  startedAt?: number
  /** Epoch milliseconds when the episode ends (Discord shows a progress bar). */
  endsAt?: number
}

export type PresenceOptions = { clientId?: string }

type Activity = {
  type?: number
  details: string
  state: string
  timestamps?: { start?: number; end?: number }
  assets?: { large_image: string; large_text?: string }
  instance: false
}

const OP_HANDSHAKE = 0
const OP_FRAME = 1
const OP_CLOSE = 2
const OP_PING = 3
const OP_PONG = 4
/** Discord's frames are small; anything bigger means the stream is garbled. */
const MAX_FRAME_BYTES = 1024 * 1024
/** Activity type 3 is "Watching". */
const ACTIVITY_WATCHING = 3

type Timing = {
  /** Calls within this window are coalesced into one update. */
  debounceMs: number
  /** After a failed connect, wait at least this long before trying again. */
  retryMs: number
  /** After a working connection drops, try again this soon. */
  reconnectMs: number
  /** Give up on a connection whose handshake gets no READY in this time. */
  readyTimeoutMs: number
}

const DEFAULT_TIMING: Timing = { debounceMs: 2000, retryMs: 60_000, reconnectMs: 1000, readyTimeoutMs: 5000 }

type State = {
  socket: net.Socket | null
  ready: boolean
  connecting: boolean
  /** Bumped whenever a connection is dropped on purpose; stale callbacks check it. */
  gen: number
  connClientId: string | null
  /** What Discord should show (null: nothing), and for which application. */
  desired: Activity | null
  desiredClientId: string | null
  /** JSON of the activity last sent on this connection, to skip repeats. */
  lastSentJson: string | null
  lastFlushAt: number
  lastFailAt: number
  debounceTimer: NodeJS.Timeout | null
  retryTimer: NodeJS.Timeout | null
  readyTimer: NodeJS.Timeout | null
  /** Logged that Discord can't be reached, until the next good connection. */
  failureLogged: boolean
  badIdLogged: boolean
  /** This Discord refused the activity type field; send without it. */
  noActivityType: boolean
  sentWithType: Set<string>
  testPaths: string[] | null
  timing: Timing
}

const STATE_KEY = Symbol.for("nightscreen.discordPresence")

function state(): State {
  const g = globalThis as unknown as Record<symbol, State | undefined>
  let s = g[STATE_KEY]
  if (!s) {
    s = {
      socket: null,
      ready: false,
      connecting: false,
      gen: 0,
      connClientId: null,
      desired: null,
      desiredClientId: null,
      lastSentJson: null,
      lastFlushAt: 0,
      lastFailAt: 0,
      debounceTimer: null,
      retryTimer: null,
      readyTimer: null,
      failureLogged: false,
      badIdLogged: false,
      noActivityType: false,
      sentWithType: new Set(),
      testPaths: null,
      timing: { ...DEFAULT_TIMING },
    }
    g[STATE_KEY] = s
  }
  return s
}

function log(message: string, extra?: unknown) {
  try {
    logEvent("discord", message, extra)
  } catch {
    // Logging must never break playback.
  }
}

/** Where Discord's IPC socket may be, in the order to try. */
export function discordIpcPaths(
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
): string[] {
  const out: string[] = []
  if (platform === "win32") {
    for (let i = 0; i < 10; i++) out.push(`\\\\?\\pipe\\discord-ipc-${i}`)
    return out
  }
  const xdg = env.XDG_RUNTIME_DIR
  const base = xdg || env.TMPDIR || env.TMP || env.TEMP || "/tmp"
  for (let i = 0; i < 10; i++) {
    out.push(path.posix.join(base, `discord-ipc-${i}`))
    if (xdg) {
      // Flatpak and Snap builds of Discord put the socket in a subfolder.
      out.push(path.posix.join(xdg, "app", "com.discordapp.Discord", `discord-ipc-${i}`))
      out.push(path.posix.join(xdg, "snap.discord", `discord-ipc-${i}`))
    }
  }
  return out
}

function candidatePaths(): string[] {
  const s = state()
  if (s.testPaths) return s.testPaths
  const all = discordIpcPaths()
  if (process.platform === "win32") return all
  // A missing Unix socket fails at once anyway; skipping it keeps the log quiet.
  return all.filter((p) => {
    try {
      return fs.existsSync(/*turbopackIgnore: true*/ p)
    } catch {
      return false
    }
  })
}

function clip(text: string, max = 128): string {
  const t = text.trim()
  const clipped = t.length > max ? `${t.slice(0, max - 1)}…` : t
  // Discord wants at least two characters.
  return clipped.length >= 2 ? clipped : clipped.padEnd(2, "​")
}

function validTime(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n) && n > 0
}

function validNumber(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n) && n >= 0
}

/** The activity Discord is sent for what's playing. */
export function buildActivity(np: PresenceInput, env: Record<string, string | undefined> = process.env): Activity {
  const show = typeof np.show === "string" && np.show.trim() ? np.show : "Nightscreen"
  const title = typeof np.title === "string" ? np.title.trim() : ""
  let state: string
  if (validNumber(np.episode)) {
    const code = episodeCode(validNumber(np.season) ? np.season : undefined, np.episode)
    state = title ? `${code} · ${title}` : code
  } else {
    state = title && title !== show.trim() ? title : "Movie"
  }
  const activity: Activity = { type: ACTIVITY_WATCHING, details: clip(show), state: clip(state), instance: false }
  const timestamps: { start?: number; end?: number } = {}
  if (validTime(np.startedAt)) timestamps.start = Math.round(np.startedAt)
  if (validTime(np.endsAt) && (timestamps.start === undefined || np.endsAt > timestamps.start)) {
    timestamps.end = Math.round(np.endsAt)
  }
  if (timestamps.start !== undefined || timestamps.end !== undefined) activity.timestamps = timestamps
  const imageKey = env.NIGHTSCREEN_DISCORD_IMAGE_KEY?.trim()
  if (imageKey) activity.assets = { large_image: imageKey, large_text: clip(show) }
  return activity
}

function resolveClientId(opts?: PresenceOptions): string | null {
  const raw = (opts?.clientId ?? process.env.NIGHTSCREEN_DISCORD_CLIENT_ID ?? "").trim()
  if (!raw) return null
  if (!/^\d{5,30}$/.test(raw)) {
    const s = state()
    if (!s.badIdLogged) {
      s.badIdLogged = true
      log("Discord client id isn't an application id (digits only); presence stays off")
    }
    return null
  }
  return raw
}

/**
 * Show what's playing on the user's Discord profile, or clear it with null.
 * Does nothing unless a Discord application id is configured. Returns at once
 * and never throws; updates within 2 s of each other are coalesced.
 */
export function setPresence(np: PresenceInput | null, opts?: PresenceOptions): void {
  try {
    const s = state()
    let clientId = resolveClientId(opts)
    if (!clientId) {
      // Still clear what an earlier call (with an explicit id) put up.
      if (np !== null || !s.socket || !s.connClientId) return
      clientId = s.connClientId
    }
    s.desired = np ? buildActivity(np) : null
    s.desiredClientId = clientId
    scheduleFlush()
  } catch (err) {
    log("presence update failed", { error: errorText(err) })
  }
}

/** Clear the presence and close the connection to Discord. Never throws. */
export function stopPresence(): void {
  try {
    const s = state()
    clearTimer(s, "debounceTimer")
    clearTimer(s, "retryTimer")
    s.desired = null
    const sock = s.socket
    const wasReady = s.ready
    dropConnection()
    if (sock && wasReady && !sock.destroyed) {
      try {
        sock.write(encodeFrame(OP_FRAME, setActivityPayload(null)))
        sock.end()
      } catch {
        sock.destroy()
      }
    } else {
      sock?.destroy()
    }
  } catch (err) {
    log("presence stop failed", { error: errorText(err) })
  }
}

function clearTimer(s: State, key: "debounceTimer" | "retryTimer" | "readyTimer") {
  const t = s[key]
  if (t) clearTimeout(t)
  s[key] = null
}

function scheduleFlush() {
  const s = state()
  if (s.debounceTimer) return // the pending flush picks up the latest call
  const wait = Math.max(0, s.lastFlushAt + s.timing.debounceMs - Date.now())
  s.debounceTimer = setTimeout(() => {
    s.debounceTimer = null
    s.lastFlushAt = Date.now()
    safeFlush()
  }, wait)
  s.debounceTimer.unref?.()
}

function scheduleRetry(delay: number) {
  const s = state()
  if (s.retryTimer || s.desired === null) return
  s.retryTimer = setTimeout(() => {
    s.retryTimer = null
    safeFlush()
  }, Math.max(0, delay))
  s.retryTimer.unref?.()
}

function safeFlush() {
  try {
    flush()
  } catch (err) {
    log("presence update failed", { error: errorText(err) })
  }
}

function flush() {
  const s = state()
  const clientId = s.desiredClientId
  if (!clientId) return
  if ((s.socket || s.connecting) && s.connClientId !== clientId) {
    const old = s.socket
    dropConnection()
    old?.destroy()
  }
  if (s.ready && s.socket) {
    sendActivity()
    return
  }
  if (s.connecting) return // READY sends the latest activity
  // Not connected means Discord shows nothing of ours: nothing to clear.
  if (s.desired === null) return
  const sinceFail = Date.now() - s.lastFailAt
  if (s.lastFailAt && sinceFail < s.timing.retryMs) {
    scheduleRetry(s.timing.retryMs - sinceFail)
    return
  }
  connect(clientId)
}

/** Forget the current connection; its late events are ignored. */
function dropConnection() {
  const s = state()
  s.gen += 1
  s.socket = null
  s.ready = false
  s.connecting = false
  s.connClientId = null
  s.lastSentJson = null
  s.sentWithType.clear()
  clearTimer(s, "readyTimer")
}

function encodeFrame(op: number, payload: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(payload), "utf8")
  const header = Buffer.alloc(8)
  header.writeInt32LE(op, 0)
  header.writeInt32LE(body.length, 4)
  return Buffer.concat([header, body])
}

function setActivityPayload(activity: Activity | null, nonce: string = randomUUID()) {
  return { cmd: "SET_ACTIVITY", args: { pid: process.pid, activity }, nonce }
}

function sendActivity() {
  const s = state()
  const sock = s.socket
  if (!sock || !s.ready || sock.destroyed) return
  let activity = s.desired
  if (activity && s.noActivityType) {
    activity = { ...activity }
    delete activity.type
  }
  const json = JSON.stringify(activity)
  if (json === s.lastSentJson) return
  s.lastSentJson = json
  const nonce = randomUUID()
  if (activity?.type !== undefined) s.sentWithType.add(nonce)
  sock.write(encodeFrame(OP_FRAME, setActivityPayload(activity, nonce)))
}

function connectFailed(reason: string) {
  const s = state()
  s.connecting = false
  s.lastFailAt = Date.now()
  if (!s.failureLogged) {
    s.failureLogged = true
    log("Discord isn't reachable; presence will retry", { reason })
  }
  scheduleRetry(s.timing.retryMs)
}

function connect(clientId: string) {
  const s = state()
  dropConnection()
  const myGen = s.gen
  s.connecting = true
  s.connClientId = clientId
  const paths = candidatePaths()

  const tryPath = (i: number) => {
    if (s.gen !== myGen) return
    if (i >= paths.length) {
      connectFailed(paths.length ? "no Discord socket answered" : "no Discord socket found")
      return
    }
    let sock: net.Socket
    try {
      sock = net.createConnection(paths[i]!)
    } catch {
      tryPath(i + 1)
      return
    }
    const onEarlyError = () => {
      sock.destroy()
      tryPath(i + 1)
    }
    sock.once("error", onEarlyError)
    sock.once("connect", () => {
      sock.off("error", onEarlyError)
      if (s.gen !== myGen) {
        sock.destroy()
        return
      }
      sock.unref()
      s.socket = sock
      attach(sock, myGen)
      s.readyTimer = setTimeout(() => {
        if (s.gen !== myGen || s.ready) return
        sock.destroy() // close handler counts it as a failed connect
      }, s.timing.readyTimeoutMs)
      s.readyTimer.unref?.()
      sock.write(encodeFrame(OP_HANDSHAKE, { v: 1, client_id: clientId }))
    })
  }
  tryPath(0)
}

function attach(sock: net.Socket, myGen: number) {
  const s = state()
  let buffer = Buffer.alloc(0)

  sock.on("data", (chunk: Buffer) => {
    if (s.gen !== myGen) return
    buffer = Buffer.concat([buffer, chunk])
    while (buffer.length >= 8) {
      const op = buffer.readInt32LE(0)
      const len = buffer.readInt32LE(4)
      if (len < 0 || len > MAX_FRAME_BYTES) {
        sock.destroy()
        return
      }
      if (buffer.length < 8 + len) break
      const body = buffer.subarray(8, 8 + len)
      buffer = buffer.subarray(8 + len)
      let msg: Record<string, unknown> | null = null
      try {
        msg = JSON.parse(body.toString("utf8"))
      } catch {
        msg = null
      }
      handleFrame(sock, myGen, op, msg, body)
      if (s.gen !== myGen) return
    }
  })

  sock.on("error", () => {
    // "close" follows and does the bookkeeping.
  })

  sock.on("close", () => {
    if (s.gen !== myGen) return
    const wasReady = s.ready
    dropConnection()
    if (wasReady) {
      log("Discord connection closed; presence will reconnect")
      scheduleRetry(s.timing.reconnectMs)
    } else {
      connectFailed("Discord closed the connection before it was ready")
    }
  })
}

function handleFrame(sock: net.Socket, myGen: number, op: number, msg: Record<string, unknown> | null, raw: Buffer) {
  const s = state()
  if (op === OP_PING) {
    const header = Buffer.alloc(8)
    header.writeInt32LE(OP_PONG, 0)
    header.writeInt32LE(raw.length, 4)
    sock.write(Buffer.concat([header, raw]))
    return
  }
  if (op === OP_CLOSE) {
    const code = typeof msg?.code === "number" ? msg.code : undefined
    const message = typeof msg?.message === "string" ? msg.message.slice(0, 200) : undefined
    log("Discord ended the presence connection", { code, message })
    sock.destroy()
    return
  }
  if (op !== OP_FRAME || !msg) return

  if (msg.cmd === "DISPATCH" && msg.evt === "READY") {
    if (s.gen !== myGen) return
    clearTimer(s, "readyTimer")
    s.ready = true
    s.connecting = false
    s.lastFailAt = 0
    s.failureLogged = false
    log("connected to Discord")
    sendActivity()
    return
  }

  if (msg.evt === "ERROR") {
    const nonce = typeof msg.nonce === "string" ? msg.nonce : ""
    const data = (msg.data ?? {}) as { code?: unknown; message?: unknown }
    if (msg.cmd === "SET_ACTIVITY" && s.sentWithType.has(nonce) && !s.noActivityType) {
      // An older Discord that doesn't take the activity type: send it without.
      s.noActivityType = true
      s.lastSentJson = null
      sendActivity()
      return
    }
    log("Discord refused a presence update", {
      code: typeof data.code === "number" ? data.code : undefined,
      message: typeof data.message === "string" ? data.message.slice(0, 200) : undefined,
    })
  }
  if (typeof msg.nonce === "string") s.sentWithType.delete(msg.nonce)
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** Tests only: connect to these socket paths instead of Discord's (null: back to normal). */
export function __setSocketPathsForTest(paths: string[] | null): void {
  state().testPaths = paths
}

/** Tests only: shorten the debounce, retry and timeout windows. */
export function __setTimingForTest(timing: Partial<Timing> | null): void {
  state().timing = { ...DEFAULT_TIMING, ...(timing ?? {}) }
}

/** Tests only: close any connection and forget backoff and flags. */
export function __resetForTest(): void {
  stopPresence()
  const s = state()
  s.lastFailAt = 0
  s.lastFlushAt = 0
  s.failureLogged = false
  s.badIdLogged = false
  s.noActivityType = false
  s.desiredClientId = null
}
