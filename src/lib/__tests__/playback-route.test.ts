import { beforeEach, describe, expect, it, vi } from "vitest"

const targets: { target: string; device?: string }[] = []
vi.mock("@/lib/orchestrator", () => ({
  setPlaybackTarget: async (target: string, device?: string) => {
    targets.push({ target, device })
    return {}
  },
}))
vi.mock("@/lib/browser-playback", async (original) => {
  const real = await original<typeof import("@/lib/browser-playback")>()
  return { ...real, playbackStatusPayload: () => ({ target: "mpv" }) }
})

const { POST } = await import("@/app/api/playback/route")

function post(body: unknown, ua?: string) {
  return POST(
    new Request("http://127.0.0.1:3847/api/playback", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        host: "127.0.0.1:3847",
        ...(ua ? { "user-agent": ua } : {}),
      },
      body: JSON.stringify(body),
    }),
  )
}

beforeEach(() => {
  targets.length = 0
})

describe("POST /api/playback device label", () => {
  it("derives the device from the User-Agent when the client sends none", async () => {
    const res = await post(
      { target: "browser" },
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15",
    )
    expect(res.status).toBe(200)
    expect(targets).toEqual([{ target: "browser", device: "iphone" }])
  })

  it("keeps a client-sent device label", async () => {
    const res = await post(
      { target: "browser", device: "pixel" },
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)",
    )
    expect(res.status).toBe(200)
    expect(targets).toEqual([{ target: "browser", device: "pixel" }])
  })
})
