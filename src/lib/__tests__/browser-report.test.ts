import { beforeEach, describe, expect, it, vi } from "vitest"
import {
  beginTakeover,
  noteBrowserHeartbeat,
  playbackTarget,
  recordBrowserLaunch,
  resetBrowserPlayback,
  setPlaybackHolder,
} from "@/lib/browser-playback"

const ended: (string | undefined)[] = []
vi.mock("@/lib/orchestrator", () => ({
  playerEnded: async (launchId?: string) => {
    ended.push(launchId)
    return {}
  },
  playerFailed: async () => ({}),
  playerClosed: async () => ({}),
}))
vi.mock("@/lib/log", () => ({ logEvent: () => undefined }))

const { POST } = await import("@/app/api/stream/report/route")

function post(body: unknown) {
  return POST(
    new Request("http://127.0.0.1:3847/api/stream/report", {
      method: "POST",
      headers: { "content-type": "application/json", host: "127.0.0.1:3847" },
      body: JSON.stringify(body),
    }),
  )
}

beforeEach(() => {
  ended.length = 0
  resetBrowserPlayback()
  setPlaybackHolder("browser", "iphone")
  recordBrowserLaunch({ launchId: "launch-now", playUrl: "http://127.0.0.1:11470/" + "b".repeat(40) + "/0" })
})

describe("browser reports", () => {
  it("accepts a heartbeat for the current launch", async () => {
    const res = await post({
      action: "heartbeat",
      launchId: "launch-now",
      position: 12,
      duration: 1400,
      paused: false,
      buffering: false,
    })
    expect(res.status).toBe(200)
    expect(noteBrowserHeartbeat({
      launchId: "launch-now",
      position: 12,
      duration: 1400,
      paused: false,
      buffering: false,
    })).toBe(true)
  })

  it("rejects a heartbeat for another launch", async () => {
    const res = await post({
      action: "heartbeat",
      launchId: "launch-old",
      position: 12,
      paused: false,
      buffering: false,
    })
    expect(res.status).toBe(409)
  })

  it("requires a launch id", async () => {
    expect((await post({ action: "ended" })).status).toBe(400)
  })

  it("passes the launch id through to ended", async () => {
    const res = await post({ action: "ended", launchId: "launch-now" })
    expect(res.status).toBe(200)
    expect(ended).toEqual(["launch-now"])
  })

  it("accepts a heartbeat while takeover is still preparing", async () => {
    resetBrowserPlayback()
    recordBrowserLaunch({ launchId: "launch-now", playUrl: "http://127.0.0.1:11470/" + "b".repeat(40) + "/0" })
    beginTakeover("iphone")
    const res = await post({
      action: "heartbeat",
      launchId: "launch-now",
      position: 12,
      paused: false,
      buffering: true,
    })
    expect(res.status).toBe(200)
    expect(playbackTarget()).toBe("mpv")
  })
})
