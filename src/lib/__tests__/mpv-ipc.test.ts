import { promises as fs } from "fs"
import net from "net"
import os from "os"
import path from "path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
  changeVolume,
  getPlaybackState,
  getStreamHealth,
  mpvCommand,
  seekBy,
  showText,
  skipCurrentRange,
  togglePause,
} from "@/lib/mpv-ipc"

let dir: string
let server: net.Server | null = null
const received: unknown[][] = []
let connections = 0
const props: Record<string, unknown> = {
  pause: false,
  "time-pos": 61.5,
  duration: 1420,
  volume: 80,
  "paused-for-cache": true,
  path: "http://127.0.0.1:11470/abc/40",
}

async function startFakeMpv() {
  server = net.createServer((sock) => {
    connections += 1
    sock.setEncoding("utf8")
    // mpv sends events unprompted; the client must ignore them.
    sock.write(`${JSON.stringify({ event: "playback-restart" })}\n`)
    let buf = ""
    sock.on("data", (chunk: string) => {
      buf += chunk
      let i = buf.indexOf("\n")
      while (i >= 0) {
        const msg = JSON.parse(buf.slice(0, i)) as { command: unknown[]; request_id: number }
        buf = buf.slice(i + 1)
        i = buf.indexOf("\n")
        received.push(msg.command)
        const [name, arg] = msg.command as [string, string]
        const reply =
          name === "get_property"
            ? arg in props
              ? { data: props[arg], error: "success" }
              : { error: "property unavailable" }
            : { error: "success" }
        sock.write(`${JSON.stringify({ ...reply, request_id: msg.request_id })}\n`)
      }
    })
  })
  await new Promise<void>((resolve) => server!.listen(process.env.NIGHTSCREEN_MPV_SOCKET, resolve))
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "ns-mpv-"))
  // Windows has named pipes where Linux and macOS have socket files.
  process.env.NIGHTSCREEN_MPV_SOCKET =
    process.platform === "win32" ? `\\\\.\\pipe\\ns-test-${process.pid}-${Date.now()}` : path.join(dir, "mpv.sock")
  received.length = 0
  connections = 0
})

afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
  server = null
  delete process.env.NIGHTSCREEN_MPV_SOCKET
  await fs.rm(dir, { recursive: true, force: true })
})

describe("mpv IPC", () => {
  it("reads playback state", async () => {
    await startFakeMpv()
    expect(await getPlaybackState()).toEqual({
      paused: false,
      position: 61.5,
      duration: 1420,
      volume: 80,
    })
  })

  it("asks for all of it over one connection", async () => {
    await startFakeMpv()
    await getPlaybackState()
    expect(connections).toBe(1)
    expect(received).toHaveLength(4)
  })

  it("still answers when mpv lacks one property (nothing loaded yet)", async () => {
    await startFakeMpv()
    const saved = props.duration
    delete props.duration
    try {
      expect(await getPlaybackState()).toMatchObject({ paused: false, duration: null, volume: 80 })
    } finally {
      props.duration = saved
    }
  })

  it("returns null when mpv isn't running", async () => {
    expect(await getPlaybackState()).toBeNull()
  })

  it("sends pause, seek and volume commands with clamped values", async () => {
    await startFakeMpv()
    await togglePause()
    await seekBy(5000)
    await changeVolume(-7.4)
    expect(received).toEqual([
      ["cycle", "pause"],
      ["seek", 600, "relative"],
      ["add", "volume", -7],
    ])
  })

  it("puts text on screen, with $ kept literal so a title can't expand mpv properties", async () => {
    await startFakeMpv()
    await showText("Up next: ${path} $5 Show · S1E2", 6000)
    expect(received).toEqual([["show-text", "Up next: $${path} $$5 Show · S1E2", 6000]])
  })

  it("cuts long text before escaping, by whole characters", async () => {
    await startFakeMpv()
    // 199 letters, then "$": cutting after escaping would leave a lone "$".
    await showText(`${"a".repeat(199)}$\{path}`, 1000)
    await showText("😀".repeat(201), 1000)
    const [first, second] = received.map((call) => call[1] as string)
    expect(first).toBe(`${"a".repeat(199)}$$`)
    expect(second).toBe("😀".repeat(200))
  })

  it("surfaces mpv errors", async () => {
    await startFakeMpv()
    await expect(mpvCommand(["get_property", "nope"])).rejects.toThrow("property unavailable")
  })

  it("asks the skip script to skip the range playback is in", async () => {
    await startFakeMpv()
    await skipCurrentRange()
    expect(received).toEqual([["script-message", "nightscreen-skip"]])
  })
})

describe("POST /api/player skip", () => {
  function post(body: unknown) {
    return import("@/app/api/player/route").then(({ POST }) =>
      POST(
        new Request("http://127.0.0.1:3847/api/player", {
          method: "POST",
          headers: { "content-type": "application/json", host: "127.0.0.1:3847" },
          body: JSON.stringify(body),
        }),
      ),
    )
  }

  it("sends the skip message to mpv and answers with the playback state", async () => {
    await startFakeMpv()
    const res = await post({ action: "skip" })
    expect(res.status).toBe(200)
    expect(received[0]).toEqual(["script-message", "nightscreen-skip"])
    expect((await res.json()).playback).toMatchObject({ position: 61.5 })
  })

  it("says so when no mpv is open", async () => {
    const res = await post({ action: "skip" })
    expect(res.status).toBe(409)
  })
})

describe("getStreamHealth", () => {
  it("says whether mpv is waiting for data, and what it opened", async () => {
    await startFakeMpv()
    expect(await getStreamHealth()).toEqual({ pausedForCache: true, path: "http://127.0.0.1:11470/abc/40" })
  })

  it("is null when no mpv is listening", async () => {
    expect(await getStreamHealth()).toBeNull()
  })
})
