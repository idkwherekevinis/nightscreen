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

/** Send one command and wait for its reply. Rejects if mpv isn't reachable. */
export function mpvCommand(command: unknown[], timeoutMs = 1500): Promise<unknown> {
  const socketPath = mpvSocketPath()
  const requestId = nextRequestId++
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath)
    let buffer = ""
    let settled = false
    const finish = (err: Error | null, value?: unknown) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      if (err) reject(err)
      else resolve(value)
    }
    const timer = setTimeout(() => finish(new Error("mpv did not answer")), timeoutMs)

    socket.setEncoding("utf8")
    socket.on("connect", () => {
      socket.write(`${JSON.stringify({ command, request_id: requestId })}\n`)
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
        if (message.request_id !== requestId) continue
        if (message.error && message.error !== "success") {
          finish(new Error(`mpv: ${message.error}`))
        } else {
          finish(null, message.data)
        }
        return
      }
    })
    socket.on("error", (err) => finish(err))
    socket.on("close", () => finish(new Error("mpv closed the connection")))
  })
}

async function getNumber(property: string): Promise<number | null> {
  try {
    const value = await mpvCommand(["get_property", property])
    return typeof value === "number" && Number.isFinite(value) ? value : null
  } catch {
    return null
  }
}

/** Current playback, or null when no mpv is listening. */
export async function getPlaybackState(): Promise<PlaybackState | null> {
  let paused: unknown
  try {
    paused = await mpvCommand(["get_property", "pause"])
  } catch {
    return null
  }
  const [position, duration, volume] = await Promise.all([
    getNumber("time-pos"),
    getNumber("duration"),
    getNumber("volume"),
  ])
  return { paused: paused === true, position, duration, volume }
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
