import { promises as fs } from "fs"
import net from "net"
import os from "os"
import path from "path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const logged: unknown[][] = []
vi.mock("@/lib/log", () => ({ logEvent: (...args: unknown[]) => logged.push(args) }))

import {
  __resetForTest,
  __setSocketPathsForTest,
  __setTimingForTest,
  buildActivity,
  discordIpcPaths,
  setPresence,
  stopPresence,
} from "@/lib/discord"

const CLIENT_ID = "123456789012345678"

type Frame = { op: number; len: number; payload: Record<string, unknown> }
type Conn = { sock: net.Socket; frames: Frame[]; ended: boolean; raw: Buffer[] }

type FakeOptions = {
  /** Delay before READY is sent, ms. */
  readyDelay?: number
  /** Answer the handshake with CLOSE 4000 instead of READY. */
  rejectHandshake?: boolean
  /** Answer SET_ACTIVITY carrying `type` with an ERROR. */
  refuseType?: boolean
}

class FakeDiscord {
  server: net.Server | null = null
  conns: Conn[] = []
  readySentAt: number[] = []
  constructor(
    public socketPath: string,
    public opts: FakeOptions = {},
  ) {}

  static frame(op: number, payload: unknown): Buffer {
    const body = Buffer.from(JSON.stringify(payload))
    const header = Buffer.alloc(8)
    header.writeInt32LE(op, 0)
    header.writeInt32LE(body.length, 4)
    return Buffer.concat([header, body])
  }

  async start() {
    this.server = net.createServer((sock) => {
      const conn: Conn = { sock, frames: [], ended: false, raw: [] }
      this.conns.push(conn)
      let buf = Buffer.alloc(0)
      sock.on("end", () => (conn.ended = true))
      sock.on("close", () => (conn.ended = true))
      sock.on("error", () => undefined)
      sock.on("data", (chunk: Buffer) => {
        conn.raw.push(chunk)
        buf = Buffer.concat([buf, chunk])
        while (buf.length >= 8) {
          const op = buf.readInt32LE(0)
          const len = buf.readInt32LE(4)
          if (buf.length < 8 + len) break
          const payload = JSON.parse(buf.subarray(8, 8 + len).toString("utf8"))
          buf = buf.subarray(8 + len)
          conn.frames.push({ op, len, payload })
          this.onFrame(conn, op, payload)
        }
      })
    })
    await new Promise<void>((resolve) => this.server!.listen(this.socketPath, resolve))
  }

  onFrame(conn: Conn, op: number, payload: Record<string, unknown>) {
    if (op === 0) {
      if (this.opts.rejectHandshake) {
        conn.sock.end(FakeDiscord.frame(2, { code: 4000, message: "Invalid Client ID" }))
        return
      }
      setTimeout(() => {
        this.readySentAt.push(Date.now())
        conn.sock.write(
          FakeDiscord.frame(1, { cmd: "DISPATCH", evt: "READY", data: { v: 1, user: { id: "1" } }, nonce: null }),
        )
      }, this.opts.readyDelay ?? 0)
      return
    }
    if (op === 1 && payload.cmd === "SET_ACTIVITY") {
      const activity = (payload.args as { activity: Record<string, unknown> | null }).activity
      if (this.opts.refuseType && activity && "type" in activity) {
        conn.sock.write(
          FakeDiscord.frame(1, {
            cmd: "SET_ACTIVITY",
            evt: "ERROR",
            data: { code: 4000, message: "child \"activity\" fails" },
            nonce: payload.nonce,
          }),
        )
        return
      }
      conn.sock.write(FakeDiscord.frame(1, { cmd: "SET_ACTIVITY", data: activity, evt: null, nonce: payload.nonce }))
    }
  }

  setActivities(): (Record<string, unknown> | null)[] {
    return this.conns.flatMap((c) =>
      c.frames
        .filter((f) => f.op === 1 && f.payload.cmd === "SET_ACTIVITY")
        .map((f) => (f.payload.args as { activity: Record<string, unknown> | null }).activity),
    )
  }

  dropAll() {
    for (const c of this.conns) c.sock.destroy()
  }

  async stop() {
    for (const c of this.conns) c.sock.destroy()
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()))
    this.server = null
  }
}

async function waitFor(check: () => boolean, timeoutMs = 2000) {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error("timed out waiting")
    await new Promise((r) => setTimeout(r, 5))
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const EPISODE = { show: "Frieren", season: 1, episode: 4, title: "The Land Where Souls Rest", startedAt: 1_700_000_000_000, endsAt: 1_700_001_440_000 }

describe("buildActivity", () => {
  it("formats an episode", () => {
    expect(buildActivity(EPISODE, {})).toEqual({
      type: 3,
      details: "Frieren",
      state: "S1E4 · The Land Where Souls Rest",
      timestamps: { start: 1_700_000_000_000, end: 1_700_001_440_000 },
      instance: false,
    })
  })

  it("says Movie without an episode number, and leaves out unknown times", () => {
    const a = buildActivity({ show: "Your Name" }, {})
    expect(a.state).toBe("Movie")
    expect(a.timestamps).toBeUndefined()
    expect(a.assets).toBeUndefined()
  })

  it("adds the large image only when the key is set", () => {
    const a = buildActivity({ show: "Frieren", episode: 2 }, { NIGHTSCREEN_DISCORD_IMAGE_KEY: "nightscreen" })
    expect(a.state).toBe("E2")
    expect(a.assets).toEqual({ large_image: "nightscreen", large_text: "Frieren" })
  })

  it("keeps fields within Discord's limits", () => {
    const a = buildActivity({ show: "X".repeat(300), episode: 1, season: 1, title: "Y".repeat(300) }, {})
    expect(a.details.length).toBe(128)
    expect(a.state.length).toBe(128)
    expect(buildActivity({ show: "K" }, {}).details.length).toBe(2)
  })
})

describe("discordIpcPaths", () => {
  it("lists the runtime dir, flatpak and snap paths on Linux", () => {
    const paths = discordIpcPaths("linux", { XDG_RUNTIME_DIR: "/run/user/1000" })
    expect(paths).toHaveLength(30)
    expect(paths.slice(0, 3)).toEqual([
      "/run/user/1000/discord-ipc-0",
      "/run/user/1000/app/com.discordapp.Discord/discord-ipc-0",
      "/run/user/1000/snap.discord/discord-ipc-0",
    ])
  })

  it("falls back to TMPDIR then /tmp", () => {
    expect(discordIpcPaths("darwin", { TMPDIR: "/var/folders/x/T/" })[0]).toBe("/var/folders/x/T/discord-ipc-0")
    expect(discordIpcPaths("linux", {})).toEqual(Array.from({ length: 10 }, (_, i) => `/tmp/discord-ipc-${i}`))
  })

  it("uses named pipes on Windows", () => {
    const paths = discordIpcPaths("win32", {})
    expect(paths[0]).toBe("\\\\?\\pipe\\discord-ipc-0")
    expect(paths).toHaveLength(10)
  })
})

describe.skipIf(process.platform === "win32")("Discord IPC", () => {
  let dir: string
  let socketPath: string
  let fake: FakeDiscord | null = null

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "ns-discord-"))
    socketPath = path.join(dir, "discord-ipc-0")
    logged.length = 0
    __resetForTest()
    __setSocketPathsForTest([path.join(dir, "missing-ipc"), socketPath])
    __setTimingForTest({ debounceMs: 40, retryMs: 300, reconnectMs: 20, readyTimeoutMs: 500 })
    process.env.NIGHTSCREEN_DISCORD_CLIENT_ID = CLIENT_ID
    delete process.env.NIGHTSCREEN_DISCORD_IMAGE_KEY
  })

  afterEach(async () => {
    __resetForTest()
    __setSocketPathsForTest(null)
    __setTimingForTest(null)
    delete process.env.NIGHTSCREEN_DISCORD_CLIENT_ID
    await fake?.stop()
    fake = null
    await fs.rm(dir, { recursive: true, force: true })
  })

  async function startFake(opts: FakeOptions = {}) {
    fake = new FakeDiscord(socketPath, opts)
    await fake.start()
    return fake
  }

  it("sends a handshake frame: opcode 0, length, {v:1, client_id}", async () => {
    const f = await startFake()
    expect(setPresence(EPISODE)).toBeUndefined()
    await waitFor(() => (f.conns[0]?.frames.length ?? 0) >= 1)
    const raw = Buffer.concat(f.conns[0]!.raw)
    expect(raw.readInt32LE(0)).toBe(0)
    const len = raw.readInt32LE(4)
    expect(JSON.parse(raw.subarray(8, 8 + len).toString("utf8"))).toEqual({ v: 1, client_id: CLIENT_ID })
  })

  it("waits for READY, then sends SET_ACTIVITY with pid, activity and a nonce", async () => {
    const f = await startFake({ readyDelay: 80 })
    setPresence(EPISODE)
    await waitFor(() => f.setActivities().length === 1)
    const conn = f.conns[0]!
    const frame = conn.frames.find((fr) => fr.op === 1)!
    expect(conn.frames[0]!.op).toBe(0)
    // Nothing but the handshake went out before READY.
    expect(conn.frames.indexOf(frame)).toBe(1)
    expect(f.readySentAt).toHaveLength(1)
    expect(frame.payload.cmd).toBe("SET_ACTIVITY")
    expect(frame.payload.nonce).toMatch(/^[0-9a-f-]{36}$/)
    expect(frame.payload.args).toEqual({
      pid: process.pid,
      activity: {
        type: 3,
        details: "Frieren",
        state: "S1E4 · The Land Where Souls Rest",
        timestamps: { start: EPISODE.startedAt, end: EPISODE.endsAt },
        instance: false,
      },
    })
  })

  it("clears with activity null", async () => {
    const f = await startFake()
    setPresence(EPISODE)
    await waitFor(() => f.setActivities().length === 1)
    setPresence(null)
    await waitFor(() => f.setActivities().length === 2)
    expect(f.setActivities()[1]).toBeNull()
    expect(f.conns).toHaveLength(1)
  })

  it("does nothing without a client id", async () => {
    delete process.env.NIGHTSCREEN_DISCORD_CLIENT_ID
    const f = await startFake()
    setPresence(EPISODE)
    await sleep(150)
    expect(f.conns).toHaveLength(0)
    // An explicit id still works.
    setPresence(EPISODE, { clientId: CLIENT_ID })
    await waitFor(() => f.setActivities().length === 1)
  })

  it("ignores a client id that isn't a number, without logging it", async () => {
    process.env.NIGHTSCREEN_DISCORD_CLIENT_ID = "not-an-id-secret"
    const f = await startFake()
    setPresence(EPISODE)
    await sleep(100)
    expect(f.conns).toHaveLength(0)
    expect(JSON.stringify(logged)).not.toContain("not-an-id-secret")
  })

  it("doesn't throw when Discord isn't running, and backs off before retrying", async () => {
    expect(() => setPresence(EPISODE)).not.toThrow()
    await sleep(80)
    // Discord starts; calls inside the backoff window don't connect.
    const f = await startFake()
    setPresence({ ...EPISODE, episode: 5 })
    await sleep(100)
    expect(f.conns).toHaveLength(0)
    // After the window it connects (on its own retry or the next call) with the latest activity.
    await waitFor(() => f.setActivities().length === 1, 1500)
    expect(f.setActivities()[0]!.state).toBe("S1E5 · The Land Where Souls Rest")
    expect(JSON.stringify(logged)).not.toContain(CLIENT_ID)
  })

  it("backs off after Discord rejects the handshake", async () => {
    const f = await startFake({ rejectHandshake: true })
    setPresence(EPISODE)
    await waitFor(() => f.conns.length === 1)
    await sleep(100)
    setPresence({ ...EPISODE, episode: 6 })
    await sleep(100)
    expect(f.conns).toHaveLength(1)
    expect(JSON.stringify(logged)).not.toContain(CLIENT_ID)
  })

  it("coalesces calls inside the debounce window", async () => {
    __setTimingForTest({ debounceMs: 200, retryMs: 300, reconnectMs: 20, readyTimeoutMs: 500 })
    const f = await startFake()
    setPresence({ show: "A", episode: 1 })
    setPresence({ show: "B", episode: 1 })
    setPresence({ show: "C", episode: 1 })
    await waitFor(() => f.setActivities().length === 1)
    await sleep(250)
    expect(f.setActivities().map((a) => a!.details)).toEqual(["C\u200b"])

    // Quiet for longer than the window: the next call goes out at once,
    // and the calls right after it are held and merged into one.
    setPresence({ show: "Dandadan", episode: 1 })
    await waitFor(() => f.setActivities().length === 2)
    setPresence({ show: "Eden", episode: 1 })
    await sleep(30)
    setPresence({ show: "Frieren", episode: 1 })
    await sleep(60)
    expect(f.setActivities()).toHaveLength(2)
    await sleep(250)
    expect(f.setActivities().map((a) => a!.details)).toEqual(["C\u200b", "Dandadan", "Frieren"])
  })

  it("doesn't resend an unchanged activity", async () => {
    const f = await startFake()
    setPresence(EPISODE)
    await waitFor(() => f.setActivities().length === 1)
    await sleep(60)
    setPresence(EPISODE)
    await sleep(100)
    expect(f.setActivities()).toHaveLength(1)
  })

  it("reconnects and restores the activity after Discord drops the connection", async () => {
    const f = await startFake()
    setPresence(EPISODE)
    await waitFor(() => f.setActivities().length === 1)
    f.dropAll()
    await waitFor(() => f.conns.length === 2 && f.setActivities().length === 2)
    expect(f.conns[1]!.frames[0]!.op).toBe(0)
    expect(f.setActivities()[1]).toEqual(f.setActivities()[0])
  })

  it("answers PING with PONG carrying the same payload", async () => {
    const f = await startFake()
    setPresence(EPISODE)
    await waitFor(() => f.setActivities().length === 1)
    const conn = f.conns[0]!
    const got: Buffer[] = []
    conn.sock.on("data", (c: Buffer) => got.push(c))
    conn.sock.write(FakeDiscord.frame(3, { ping: 42 }))
    await waitFor(() => conn.frames.some((fr) => fr.op === 4))
    expect(conn.frames.find((fr) => fr.op === 4)!.payload).toEqual({ ping: 42 })
  })

  it("sends the activity without a type when Discord refuses it", async () => {
    const f = await startFake({ refuseType: true })
    setPresence(EPISODE)
    await waitFor(() => f.setActivities().length === 2)
    expect(f.setActivities()[0]).toHaveProperty("type", 3)
    expect(f.setActivities()[1]).not.toHaveProperty("type")
    expect(f.setActivities()[1]!.details).toBe("Frieren")
  })

  it("stopPresence clears the activity and closes the connection", async () => {
    const f = await startFake()
    setPresence(EPISODE)
    await waitFor(() => f.setActivities().length === 1)
    expect(stopPresence()).toBeUndefined()
    await waitFor(() => f.conns[0]!.ended)
    expect(f.setActivities()[1]).toBeNull()
    await sleep(100)
    expect(f.conns).toHaveLength(1) // no reconnect after a deliberate stop
  })

  it("shares one connection across module copies via globalThis", async () => {
    const f = await startFake()
    vi.resetModules()
    const other = await import("@/lib/discord")
    setPresence(EPISODE)
    await waitFor(() => f.setActivities().length === 1)
    await sleep(60)
    other.setPresence({ ...EPISODE, episode: 9 })
    await waitFor(() => f.setActivities().length === 2)
    expect(f.conns).toHaveLength(1)
  })
})
