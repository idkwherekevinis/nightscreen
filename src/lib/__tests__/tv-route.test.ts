import { beforeEach, describe, expect, it, vi } from "vitest"

const calls: unknown[][] = []
vi.mock("@/lib/orchestrator", () => {
  const record =
    (name: string) =>
    async (...args: unknown[]) => {
      calls.push([name, ...args])
      return {}
    }
  return {
    advance: record("advance"),
    playerClosed: record("playerClosed"),
    playerEnded: record("playerEnded"),
    playerFailed: record("playerFailed"),
    replayCurrent: record("replayCurrent"),
    setSleepTimer: record("setSleepTimer"),
    startTv: record("startTv"),
    stopTv: record("stopTv"),
  }
})
vi.mock("@/lib/log", () => ({ logEvent: () => undefined }))

const { POST } = await import("@/app/api/tv/route")

function post(body: unknown) {
  return POST(
    new Request("http://127.0.0.1:3847/api/tv", {
      method: "POST",
      headers: { "content-type": "application/json", host: "127.0.0.1:3847" },
      body: JSON.stringify(body),
    }),
  )
}

beforeEach(() => {
  calls.length = 0
})

describe("POST /api/tv exit reports", () => {
  it("sends a failed player to the skip path, with its launch id", async () => {
    const res = await post({ action: "failed", code: 2, launchId: "abc-1" })
    expect(res.status).toBe(200)
    expect(calls).toEqual([["playerFailed", "abc-1", 2]])
  })

  it("passes the launch id with ended and closed", async () => {
    await post({ action: "ended", launchId: "abc-1" })
    await post({ action: "closed", position: 612, duration: 1420, launchId: "abc-1" })
    expect(calls).toEqual([
      ["playerEnded", "abc-1"],
      ["playerClosed", { position: 612, duration: 1420 }, "abc-1"],
    ])
  })

  it("treats a report without a launch id (older wrapper) as before", async () => {
    await post({ action: "ended" })
    expect(calls).toEqual([["playerEnded", undefined]])
  })

  it("drops a malformed launch id", async () => {
    await post({ action: "ended", launchId: { evil: true } })
    expect(calls).toEqual([["playerEnded", undefined]])
  })
})
