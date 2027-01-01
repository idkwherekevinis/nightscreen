import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/log", () => ({ logEvent: () => undefined }))

const { playTopStream } = await import("@/lib/player")

describe("playTopStream launch guard", () => {
  it("drops a mock launch that is no longer wanted", async () => {
    const result = await playTopStream("tt1", 1, 1, { mock: true, shouldLaunch: () => false })
    expect(result).toMatchObject({ ok: false, cancelled: true })
  })

  it("plays a mock launch that is still wanted", async () => {
    const result = await playTopStream("tt1", 1, 1, { mock: true, shouldLaunch: () => true })
    expect(result).toMatchObject({ ok: true, mock: true })
    expect(result.cancelled).toBeUndefined()
  })
})

describe("mpvScreenArgs", async () => {
  const { mpvScreenArgs } = await import("@/lib/player")
  const displays = [
    { id: "DP-1", label: "LG HDR 4K", primary: false },
    { id: "eDP-1", label: "eDP-1", primary: true },
  ]

  it("adds both screen flags when the saved id is connected", () => {
    expect(mpvScreenArgs("DP-1", displays)).toEqual(["--screen-name=DP-1", "--fs-screen-name=DP-1"])
  })

  it("adds no flags when the saved id is disconnected", () => {
    expect(mpvScreenArgs("HDMI-A-1", displays)).toEqual([])
  })

  it("adds no flags when the choice is automatic", () => {
    expect(mpvScreenArgs(null, displays)).toEqual([])
  })
})

describe("isSafePlayUrl", async () => {
  const { isSafePlayUrl } = await import("@/lib/player")
  it("accepts http and https", () => {
    expect(isSafePlayUrl("http://127.0.0.1:11470/abc/0")).toBe(true)
    expect(isSafePlayUrl("https://example.com/v.mkv")).toBe(true)
  })
  it("rejects anything else", () => {
    expect(isSafePlayUrl("--script=/tmp/x.lua")).toBe(false)
    expect(isSafePlayUrl("file:///etc/passwd")).toBe(false)
    expect(isSafePlayUrl("")).toBe(false)
  })
})

describe("heap for the streaming server", () => {
  const GB = 1024 * 1024 * 1024
  it("gives half the memory, between 2 and 4 GB", async () => {
    const { streamServerNodeOptions } = await import("@/lib/player")
    expect(streamServerNodeOptions({}, 16 * GB)).toBe("--max-old-space-size=4096")
    expect(streamServerNodeOptions({}, 6 * GB)).toBe("--max-old-space-size=3072")
    expect(streamServerNodeOptions({}, 2 * GB)).toBe("--max-old-space-size=2048")
  })
  it("uses NIGHTSCREEN_STREAM_SERVER_HEAP_MB and keeps other NODE_OPTIONS", async () => {
    const { streamServerNodeOptions } = await import("@/lib/player")
    expect(
      streamServerNodeOptions(
        { NIGHTSCREEN_STREAM_SERVER_HEAP_MB: "6144", NODE_OPTIONS: "--trace-warnings --max-old-space-size=100" },
        16 * GB,
      ),
    ).toBe("--trace-warnings --max-old-space-size=6144")
  })
})
