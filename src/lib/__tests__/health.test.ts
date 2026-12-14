import { afterEach, describe, expect, it, vi } from "vitest"
import { DEFAULT_POLICY, type AppStore } from "@/lib/types"

let store: Partial<AppStore>
let sources: string[]
vi.mock("@/lib/store", () => ({ readStore: async () => store }))
vi.mock("@/lib/sources", () => ({ activeSourceUrls: async () => sources }))

const { runHealthCheck } = await import("@/lib/health")
type Probes = Parameters<typeof runHealthCheck>[0] & object

function reset() {
  store = {
    shows: [{ id: "a", enabled: true } as AppStore["shows"][number]],
    policy: { ...DEFAULT_POLICY },
  }
  sources = ["https://a.example"]
}
reset()
afterEach(reset)

function probes(over: Partial<Probes> = {}): Probes {
  return {
    which: async () => true,
    mpvVersion: async () => "mpv 0.39.0",
    streamServerUp: async () => true,
    hasDisplay: () => true,
    serverScriptExists: () => false,
    ...over,
  }
}

const byId = (report: Awaited<ReturnType<typeof runHealthCheck>>, id: string) =>
  report.checks.find((c) => c.id === id)

describe("runHealthCheck", () => {
  it("is all green on a complete setup", async () => {
    const report = await runHealthCheck(probes())
    expect(report.ok).toBe(true)
    expect(report.checks.every((c) => c.status === "ok")).toBe(true)
  })

  it("fails without mpv and says how to fix it", async () => {
    const report = await runHealthCheck(probes({ mpvVersion: async () => null }))
    expect(report.ok).toBe(false)
    expect(byId(report, "mpv")).toMatchObject({ status: "fail" })
    expect(byId(report, "mpv")?.fix).toMatch(/install mpv/i)
  })

  it("accepts a stopped server when Stremio can start it", async () => {
    const report = await runHealthCheck(probes({ streamServerUp: async () => false }))
    expect(byId(report, "stream-server")?.status).toBe("ok")
  })

  it("fails when no server runs and nothing can start one", async () => {
    const report = await runHealthCheck(
      probes({
        streamServerUp: async () => false,
        which: async (bin) => bin !== "stremio",
      }),
    )
    expect(byId(report, "stream-server")?.status).toBe("fail")
  })

  it("fails with no sources or no shows", async () => {
    sources = []
    store.shows = []
    const report = await runHealthCheck(probes())
    expect(byId(report, "sources")?.status).toBe("fail")
    expect(byId(report, "shelf")?.status).toBe("fail")
  })

  it("only warns about missing players while mock launches are on", async () => {
    store.policy = { ...DEFAULT_POLICY, mockLaunch: true }
    const report = await runHealthCheck(probes({ mpvVersion: async () => null }))
    expect(report.ok).toBe(true)
    expect(byId(report, "mock")?.status).toBe("warn")
    expect(byId(report, "mpv")?.status).toBe("warn")
  })
})

describe("runHealthCheck on other systems", () => {
  it("gives Mac install advice and skips Linux-only checks", async () => {
    store.policy = { ...DEFAULT_POLICY, stayAwake: true }
    const report = await runHealthCheck(
      probes({ os: "mac", mpvVersion: async () => null, which: async (bin) => bin !== "curl" && bin !== "systemd-inhibit" }),
    )
    expect(byId(report, "mpv")?.fix).toMatch(/brew install mpv/)
    expect(byId(report, "curl")).toBeUndefined()
    expect(byId(report, "stay-awake")).toBeUndefined()
  })

  it("gives Windows install advice", async () => {
    const report = await runHealthCheck(probes({ os: "windows", mpvVersion: async () => null }))
    expect(byId(report, "mpv")?.fix).toMatch(/mpv\.exe/)
  })
})
