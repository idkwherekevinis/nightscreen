import { beforeEach, describe, expect, it, vi } from "vitest"
import { DEFAULT_POLICY, DEFAULT_STORE, type AppStore } from "@/lib/types"

let memStore: AppStore
vi.mock("@/lib/store", () => ({
  readStore: async () => structuredClone(memStore),
  updateStore: async (mutator: (s: AppStore) => AppStore | void) => {
    const current = structuredClone(memStore)
    memStore = structuredClone(mutator(current) ?? current)
    return structuredClone(memStore)
  },
}))
vi.mock("@/lib/orchestrator", () => ({ clearEpisodeCache: () => undefined }))

const { PUT } = await import("@/app/api/policy/route")

function put(body: unknown) {
  return PUT(
    new Request("http://127.0.0.1:3847/api/policy", {
      method: "PUT",
      headers: { "content-type": "application/json", host: "127.0.0.1:3847" },
      body: JSON.stringify(body),
    }),
  )
}

beforeEach(() => {
  memStore = structuredClone({ ...DEFAULT_STORE, policy: { ...DEFAULT_POLICY } })
})

describe("PUT /api/policy", () => {
  it("applies known settings", async () => {
    const res = await put({ mode: "continue-then-hop", bingeCount: 5, stayAwake: false })
    expect(res.status).toBe(200)
    expect(memStore.policy).toMatchObject({ mode: "continue-then-hop", bingeCount: 5, stayAwake: false })
  })

  it("ignores unknown keys and wrong types", async () => {
    await put({ mode: "chaos", mockLaunch: "yes", evil: 1, bingeCount: 99 })
    expect(memStore.policy.mode).toBe(DEFAULT_POLICY.mode)
    expect(memStore.policy.mockLaunch).toBe(DEFAULT_POLICY.mockLaunch)
    expect(memStore.policy).not.toHaveProperty("evil")
    expect(memStore.policy.bingeCount).toBe(12)
  })

  it("rejects a body that isn't an object", async () => {
    expect((await put([1, 2])).status).toBe(400)
  })

  it("takes audio and subtitle settings and cleans the language list", async () => {
    await put({ audioPreference: "dub", subtitles: false, subtitleLanguages: " spa, por ;rm -rf, spa " })
    expect(memStore.policy).toMatchObject({
      audioPreference: "dub",
      subtitles: false,
      subtitleLanguages: "spa,por",
    })
  })

  it("ignores an unknown audio choice", async () => {
    await put({ audioPreference: "klingon" })
    expect(memStore.policy.audioPreference).toBe("original")
  })
})
