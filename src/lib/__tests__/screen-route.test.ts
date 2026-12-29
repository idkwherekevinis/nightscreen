import { beforeEach, describe, expect, it, vi } from "vitest"

let available = true
const calls: string[] = []
vi.mock("@/lib/screen", () => ({
  getScreen: async () => ({ available, on: true, pausedByScreenOff: false }),
  screenOff: async () => {
    calls.push("off")
    return { available: true, on: false, pausedByScreenOff: true }
  },
  screenOn: async () => {
    calls.push("on")
    return { available: true, on: true, pausedByScreenOff: false }
  },
}))

const { GET, POST } = await import("@/app/api/screen/route")

function post(body: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request("http://127.0.0.1:3847/api/screen", {
      method: "POST",
      headers: { "content-type": "application/json", host: "127.0.0.1:3847", ...headers },
      body: JSON.stringify(body),
    }),
  )
}

beforeEach(() => {
  available = true
  calls.length = 0
})

describe("/api/screen", () => {
  it("reports the screen", async () => {
    expect(await (await GET(new Request("http://127.0.0.1:3847/api/screen"))).json()).toEqual({ available: true, on: true, pausedByScreenOff: false })
  })

  it("turns the screen off and on", async () => {
    expect((await (await post({ action: "off" })).json()).on).toBe(false)
    expect((await (await post({ action: "on" })).json()).on).toBe(true)
    expect(calls).toEqual(["off", "on"])
  })

  it("rejects cross-site requests", async () => {
    const res = await post({ action: "off" }, { origin: "https://evil.example", "sec-fetch-site": "cross-site" })
    expect(res.status).toBe(403)
    expect(calls).toEqual([])
  })

  it("rejects an unknown action", async () => {
    expect((await post({ action: "dim" })).status).toBe(400)
  })

  it("answers 409 where the screen can't be controlled", async () => {
    available = false
    expect((await post({ action: "off" })).status).toBe(409)
    expect(calls).toEqual([])
  })
})
