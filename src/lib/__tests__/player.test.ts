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
