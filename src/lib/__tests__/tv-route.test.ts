import { beforeEach, describe, expect, it, vi } from "vitest"

const calls: unknown[][] = []
vi.mock("@/lib/orchestrator", () => {
  const record =
    (name: string) =>
    async (...args: unknown[]) => {
      calls.push([name, ...args])
      return {}
    }
  class NotPlayingError extends Error {}
  return {
    NotPlayingError,
    notThisOne: async (kind: string, episodeId?: string, launchId?: string) => {
      calls.push(["notThisOne", kind, episodeId, launchId])
      if (episodeId === "gone:1:1") throw new NotPlayingError("That episode isn't playing any more.")
      return { shows: [], history: { a: { "x:1:1": 1 } } }
    },
    advance: record("advance"),
    playerClosed: record("playerClosed"),
    playerEnded: record("playerEnded"),
    playerFailed: record("playerFailed"),
    replayCurrent: record("replayCurrent"),
    setSleepTimer: record("setSleepTimer"),
    startTv: async () => {
      calls.push(["startTv"])
      return {
        shows: [],
        history: {},
        sources: [{ url: "https://debrid.example/realdebrid=SECRETKEY1234567890abcdef/", name: "Debrid", enabled: true }],
      }
    },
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

describe("POST /api/tv Not this one", () => {
  it.each(["skip", "never", "drop-show"])("passes %s on with the episode the button showed", async (action) => {
    const res = await post({ action, episodeId: "tt1:1:2" })
    expect(res.status).toBe(200)
    expect(calls).toEqual([["notThisOne", action, "tt1:1:2", undefined]])
  })

  it("works without an episode id (older clients)", async () => {
    await post({ action: "skip" })
    expect(calls).toEqual([["notThisOne", "skip", undefined, undefined]])
  })

  it("refuses a malformed episode id", async () => {
    const res = await post({ action: "never", episodeId: { evil: true } })
    expect(res.status).toBe(400)
    expect(calls).toEqual([])
  })

  it("answers 409 when the episode is no longer playing", async () => {
    const res = await post({ action: "never", episodeId: "gone:1:1" })
    expect(res.status).toBe(409)
  })

  it("passes the launch id the button was showing", async () => {
    await post({ action: "skip", episodeId: "tt1:1:2", launchId: "launch-7" })
    expect(calls).toEqual([["notThisOne", "skip", "tt1:1:2", "launch-7"]])
  })

  it("doesn't send the play history to the client", async () => {
    const res = await post({ action: "skip" })
    expect(await res.json()).toEqual({ shows: [] })
  })
})

describe("POST /api/tv answers", () => {
  it("never contain a raw addon URL (they can hold debrid keys)", async () => {
    const res = await post({ action: "start" })
    const text = await res.text()
    expect(text).not.toContain("SECRETKEY")
    expect(JSON.parse(text).sources[0]).toMatchObject({ name: "Debrid", url: expect.stringContaining("…") })
    expect(JSON.parse(text)).not.toHaveProperty("history")
  })
})
