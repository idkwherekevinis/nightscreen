import { promises as fs } from "fs"
import os from "os"
import path from "path"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

/**
 * On macOS and Windows the server starts mpv itself and reports how it ended.
 * Pretend to be a Mac and use a stand-in mpv that "closes by hand" at 612 s.
 */
vi.mock("@/lib/log", () => ({ logEvent: () => undefined }))
// The order things happen in a launch (prefs read, launch guard asked).
const events: string[] = []
vi.mock("@/lib/store", () => ({
  readStore: async () => {
    events.push("prefs")
    throw new Error("no store")
  },
}))
vi.mock("@/lib/platform", async (original) => {
  const real = await original<typeof import("@/lib/platform")>()
  return {
    ...real,
    currentOs: () => "mac",
    // Some other mpv window is open: it must not count as Nightscreen's.
    isProcessRunning: async () => true,
    killProcesses: async () => {
      throw new Error("must not kill mpv processes by name")
    },
  }
})

let dir: string
const reports: unknown[] = []
const realFetch = globalThis.fetch

beforeAll(async () => {
  if (process.platform === "win32") return
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "ns-watch-"))
  const fake = path.join(dir, "mpv")
  await fs.writeFile(
    fake,
    [
      "#!/bin/sh",
      'if [ "${FAKE_MPV_CODE:-7}" = 7 ]; then printf "612 1420\\n" > "$NIGHTSCREEN_CLOSE_FILE"; fi',
      'exit "${FAKE_MPV_CODE:-7}"',
      "",
    ].join("\n"),
    { mode: 0o755 },
  )
  process.env.NIGHTSCREEN_MPV = fake
  process.env.NIGHTSCREEN_MPV_SOCKET = path.join(dir, "none.sock")
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    reports.push({ url, body: JSON.parse(String(init?.body)) })
    return new Response("{}")
  }) as typeof fetch
})

afterAll(async () => {
  globalThis.fetch = realFetch
  delete process.env.NIGHTSCREEN_MPV
  delete process.env.NIGHTSCREEN_MPV_SOCKET
  if (dir) await fs.rm(dir, { recursive: true, force: true })
})

const prepared = {
  key: "tt1:1:1",
  imdbId: "tt1",
  season: 1,
  episode: 1,
  playUrl: "http://127.0.0.1:11470/abc/0",
  label: "Test",
  preparedAt: Date.now(),
}

describe.skipIf(process.platform === "win32")("watched launch", () => {
  it("reports a hand-closed player with its position", async () => {
    const { launchPreparedStream } = await import("@/lib/player")
    const result = await launchPreparedStream({
      key: "tt1:1:1",
      imdbId: "tt1",
      season: 1,
      episode: 1,
      playUrl: "http://127.0.0.1:11470/abc/0",
      label: "Test",
      preparedAt: Date.now(),
    })
    expect(result.ok).toBe(true)
    await vi.waitFor(() => expect(reports).toHaveLength(1), { timeout: 3000 })
    expect(reports[0]).toMatchObject({
      url: expect.stringMatching(/\/api\/tv$/),
      body: { action: "closed", position: 612, duration: 1420 },
    })
  })

  it("reports a stream mpv couldn't open, with its launch id", async () => {
    const { launchPreparedStream } = await import("@/lib/player")
    reports.length = 0
    process.env.FAKE_MPV_CODE = "2"
    try {
      const result = await launchPreparedStream(prepared, { launchId: "launch-42" })
      expect(result.ok).toBe(true)
      await vi.waitFor(() => expect(reports).toHaveLength(1), { timeout: 3000 })
    } finally {
      delete process.env.FAKE_MPV_CODE
    }
    expect(reports[0]).toMatchObject({ body: { action: "failed", code: 2, launchId: "launch-42" } })
  })

  it("reads the playback prefs before the last launch check, not after", async () => {
    const { launchPreparedStream } = await import("@/lib/player")
    reports.length = 0
    events.length = 0
    await launchPreparedStream(prepared, {
      shouldLaunch: () => {
        events.push("guard")
        return true
      },
    })
    expect(events.at(-1)).toBe("guard")
    expect(events.indexOf("prefs")).toBeGreaterThan(events.indexOf("guard"))
    await vi.waitFor(() => expect(reports).toHaveLength(1), { timeout: 3000 })
  })

  it("doesn't count another mpv window as Nightscreen's player", async () => {
    const { isPlayerRunning } = await import("@/lib/player")
    expect(await isPlayerRunning()).toBe(false)
  })
})
