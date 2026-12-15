import fs from "fs"
import net from "net"
import os from "os"
import path from "path"

/**
 * Talk to the running mpv over its JSON IPC socket, so the panel and the
 * phone remote can pause, seek and change volume.
 * https://mpv.io/manual/stable/#json-ipc
 */

export type PlaybackState = {
  paused: boolean
  /** Seconds into the file. */
  position: number | null
  /** Length of the file in seconds, when mpv knows it. */
  duration: number | null
  volume: number | null
}

export function mpvSocketPath(): string {
  const override = process.env.NIGHTSCREEN_MPV_SOCKET
  if (override) return override
  // Windows has no Unix sockets; mpv takes a named pipe there instead.
  if (process.platform === "win32") return "\\\\.\\pipe\\nightscreen-mpv"
  const uid = typeof process.getuid === "function" ? process.getuid() : 1000
  const runtime = process.env.XDG_RUNTIME_DIR || `/run/user/${uid}`
  const dir = fs.existsSync(/*turbopackIgnore: true*/ runtime) ? runtime : os.tmpdir()
  return path.join(dir, "nightscreen-mpv.sock")
}

let nextRequestId = 1

type Reply = { ok: true; data: unknown } | { ok: false; error: string }

/**
 * Send several commands over one connection and wait for every reply. Each
 * command gets its own request_id, so replies can arrive in any order and
 * mpv's unrelated events on the same socket are skipped. Rejects only when
 * mpv can't be reached or doesn't answer in time; a command mpv refuses
 * comes back as { ok: false }.
 */
export function mpvRequests(commands: unknown[][], timeoutMs = 1500): Promise<Reply[]> {
  const socketPath = mpvSocketPath()
  const ids = commands.map(() => nextRequestId++)
  return new Promise((resolve, reject) => {
    const replies = new Map<number, Reply>()
    const socket = net.createConnection(socketPath)
    let buffer = ""
    let settled = false
    const finish = (err: Error | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      if (err) reject(err)
      else resolve(ids.map((id) => replies.get(id)!))
    }
    const timer = setTimeout(() => finish(new Error("mpv did not answer")), timeoutMs)

    socket.setEncoding("utf8")
    socket.on("connect", () => {
      socket.write(
        commands.map((command, i) => `${JSON.stringify({ command, request_id: ids[i] })}\n`).join(""),
      )
    })
    socket.on("data", (chunk: string) => {
      buffer += chunk
      let newline = buffer.indexOf("\n")
      while (newline >= 0) {
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        newline = buffer.indexOf("\n")
        let message: { request_id?: number; error?: string; data?: unknown }
        try {
          message = JSON.parse(line)
        } catch {
          continue
        }
        // mpv also sends unrelated events on the same socket; skip them.
        if (typeof message.request_id !== "number" || !ids.includes(message.request_id)) continue
        replies.set(
          message.request_id,
          message.error && message.error !== "success"
            ? { ok: false, error: message.error }
            : { ok: true, data: message.data },
        )
        if (replies.size === ids.length) {
          finish(null)
          return
        }
      }
    })
    socket.on("error", (err) => finish(err))
    socket.on("close", () => finish(new Error("mpv closed the connection")))
  })
}

/** Send one command and wait for its reply. Rejects if mpv isn't reachable. */
export async function mpvCommand(command: unknown[], timeoutMs = 1500): Promise<unknown> {
  const [reply] = await mpvRequests([command], timeoutMs)
  if (!reply!.ok) throw new Error(`mpv: ${reply!.error}`)
  return reply!.data
}

function asNumber(reply: Reply | undefined): number | null {
  return reply?.ok && typeof reply.data === "number" && Number.isFinite(reply.data) ? reply.data : null
}

/**
 * Current playback, or null when no mpv is listening. All four properties
 * are asked for over one connection (the panel polls this every few seconds).
 */
export async function getPlaybackState(): Promise<PlaybackState | null> {
  let replies: Reply[]
  try {
    replies = await mpvRequests([
      ["get_property", "pause"],
      ["get_property", "time-pos"],
      ["get_property", "duration"],
      ["get_property", "volume"],
    ])
  } catch {
    return null
  }
  const [paused, position, duration, volume] = replies
  if (!paused?.ok) return null
  return {
    paused: paused.data === true,
    position: asNumber(position),
    duration: asNumber(duration),
    volume: asNumber(volume),
  }
}

export type StreamHealth = {
  /** mpv has run out of buffered data and waits for more (it is not a pause the viewer chose). */
  pausedForCache: boolean
  /** What mpv opened: a URL or a file path. */
  path: string | null
}

/**
 * Whether mpv is starved for data, and what it is playing. Null when no mpv
 * is listening. Separate from getPlaybackState, which the panel polls and
 * shows, because only TV mode's watch needs these.
 */
export async function getStreamHealth(): Promise<StreamHealth | null> {
  let replies: Reply[]
  try {
    replies = await mpvRequests([
      ["get_property", "paused-for-cache"],
      ["get_property", "path"],
    ])
  } catch {
    return null
  }
  const [starved, opened] = replies
  return {
    pausedForCache: starved?.ok === true && starved.data === true,
    path: opened?.ok && typeof opened.data === "string" ? opened.data : null,
  }
}

export async function togglePause(): Promise<void> {
  await mpvCommand(["cycle", "pause"])
}

export async function seekBy(seconds: number): Promise<void> {
  const clamped = Math.max(-600, Math.min(600, Math.round(seconds)))
  await mpvCommand(["seek", clamped, "relative"])
}

export async function changeVolume(delta: number): Promise<void> {
  const clamped = Math.max(-50, Math.min(50, Math.round(delta)))
  await mpvCommand(["add", "volume", clamped])
}

/** Show a line of text over the video (mpv's OSD) for `durationMs`. */
export async function showText(text: string, durationMs = 6000): Promise<void> {
  // Cut first, by code points (an emoji or a CJK surrogate pair stays whole),
  // then escape: mpv expands ${property} in show-text, so a title can't read
  // mpv's state, and cutting after escaping could split a "$$" in two.
  const plain = Array.from(text).slice(0, 200).join("").replace(/\$/g, "$$$$")
  await mpvCommand(["show-text", plain, Math.round(durationMs)])
}

/**
 * Skip the opening, ending or recap playback is in. scripts/mpv-skip.lua
 * listens for this message; with no range under way it does nothing.
 */
export async function skipCurrentRange(): Promise<void> {
  await mpvCommand(["script-message", "nightscreen-skip"])
}

/** Pause or resume for sure, unlike togglePause. */
export async function setPaused(paused: boolean): Promise<void> {
  await mpvCommand(["set_property", "pause", paused])
}
