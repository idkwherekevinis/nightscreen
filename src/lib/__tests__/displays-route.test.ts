import { beforeEach, describe, expect, it, vi } from "vitest"
import { DEFAULT_POLICY, DEFAULT_STORE, type AppStore, type Display } from "@/lib/types"

let memStore: AppStore
vi.mock("@/lib/store", () => ({
  readStore: async () => structuredClone(memStore),
  updateStore: async (mutator: (s: AppStore) => AppStore | void) => {
    const current = structuredClone(memStore)
    memStore = structuredClone(mutator(current) ?? current)
    return structuredClone(memStore)
  },
}))

let listed: Display[] = []
vi.mock("@/lib/platform", () => ({
  listDisplays: async () => listed,
}))

const { GET, PUT } = await import("@/app/api/displays/route")
const { OPEN_ON_MAX_LENGTH, parseOpenOn } = await import("@/lib/displays")

function put(body: unknown, headers: Record<string, string> = {}) {
  return PUT(
    new Request("http://127.0.0.1:3847/api/displays", {
      method: "PUT",
      headers: { "content-type": "application/json", host: "127.0.0.1:3847", ...headers },
      body: JSON.stringify(body),
    }),
  )
}

beforeEach(() => {
  memStore = structuredClone({ ...DEFAULT_STORE, policy: { ...DEFAULT_POLICY } })
  listed = [
    { id: "DP-1", label: "LG HDR 4K", primary: false },
    { id: "eDP-1", label: "eDP-1", primary: true },
  ]
})

describe("parseOpenOn", () => {
  it("accepts null and a non-empty id", () => {
    expect(parseOpenOn(null)).toEqual({ ok: true, openOn: null })
    expect(parseOpenOn("DP-1")).toEqual({ ok: true, openOn: "DP-1" })
  })

  it("rejects a missing value, empty string, wrong type, or absurd length", () => {
    expect(parseOpenOn(undefined).ok).toBe(false)
    expect(parseOpenOn("").ok).toBe(false)
    expect(parseOpenOn(1).ok).toBe(false)
    expect(parseOpenOn("x".repeat(OPEN_ON_MAX_LENGTH + 1)).ok).toBe(false)
    expect(parseOpenOn("x".repeat(OPEN_ON_MAX_LENGTH)).ok).toBe(true)
  })
})

describe("/api/displays", () => {
  it("lists connected displays and the saved choice", async () => {
    const res = await GET(new Request("http://127.0.0.1:3847/api/displays"))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ displays: listed, openOn: null })
  })

  it("saves a connected id and returns the same shape as GET", async () => {
    const res = await put({ openOn: "DP-1" })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ displays: listed, openOn: "DP-1" })
    expect(memStore.policy.openOn).toBe("DP-1")
  })

  it("saves an id that isn't currently connected", async () => {
    const res = await put({ openOn: "HDMI-A-1" })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ displays: listed, openOn: "HDMI-A-1" })
    expect(memStore.policy.openOn).toBe("HDMI-A-1")
  })

  it("clears the choice with null", async () => {
    memStore.policy.openOn = "DP-1"
    const res = await put({ openOn: null })
    expect(await res.json()).toEqual({ displays: listed, openOn: null })
  })

  it("rejects an invalid body", async () => {
    expect((await put({ openOn: "" })).status).toBe(400)
    expect((await put({ openOn: 1 })).status).toBe(400)
    expect((await put({ openOn: "x".repeat(OPEN_ON_MAX_LENGTH + 1) })).status).toBe(400)
    expect((await put({})).status).toBe(400)
    expect((await put([1])).status).toBe(400)
    expect(memStore.policy.openOn).toBe(DEFAULT_POLICY.openOn)
  })

  it("rejects cross-site writes", async () => {
    const res = await put({ openOn: "DP-1" }, { origin: "https://evil.example", "sec-fetch-site": "cross-site" })
    expect(res.status).toBe(403)
    expect(memStore.policy.openOn).toBe(DEFAULT_POLICY.openOn)
  })
})
