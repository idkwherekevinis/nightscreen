import { describe, expect, it, vi } from "vitest"
import { DEFAULT_POLICY } from "@/lib/types"

vi.mock("@/lib/log", () => ({ logEvent: () => undefined }))

const { clientStore } = await import("@/lib/client-store")

describe("clientStore", () => {
  it("keeps the token server-side even without sources or history", () => {
    const store = { policy: { ...DEFAULT_POLICY, tmdbKey: "private" } }
    const status = clientStore(store)
    expect(status.policy).toMatchObject({ tmdbKeySet: true })
    expect(status.policy).not.toHaveProperty("tmdbKey")
    expect(store.policy.tmdbKey).toBe("private")
  })
  it("drops the play history and redacts saved addon URLs", () => {
    const out = clientStore({
      shows: [],
      history: { a: { "tt1:1:1": 1 } },
      sources: [{ url: "https://debrid.example/realdebrid=SECRETKEY1234567890abcdef", name: "D", enabled: true }],
    })
    expect(out).not.toHaveProperty("history")
    expect(JSON.stringify(out)).not.toContain("SECRETKEY")
    expect(out.sources[0]).toMatchObject({ name: "D", enabled: true, id: expect.any(String) })
  })

  it("leaves a store without sources as it is", () => {
    expect(clientStore({ shows: [], history: {} })).toEqual({ shows: [] })
  })
})
