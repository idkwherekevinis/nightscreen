import { describe, expect, it, vi } from "vitest"
import type { HealthReport } from "@/lib/health"

const report: HealthReport = {
  checkedAt: "2026-01-01T00:00:00.000Z",
  ok: false,
  checks: [
    { id: "mpv", label: "mpv", status: "fail", detail: "mpv isn't installed", fix: "Install mpv" },
    { id: "shelf", label: "Shelf", status: "ok", detail: "3 shows" },
  ],
}

const runHealthCheck = vi.fn(async () => report)
vi.mock("@/lib/health", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/health")>()),
  runHealthCheck: () => runHealthCheck(),
}))

const { GET } = await import("@/app/api/health/route")

describe("GET /api/health", () => {
  it("returns the setup report", async () => {
    const res = await (GET as (request?: Request) => Promise<Response>)(
      new Request("http://127.0.0.1:3847/api/health"),
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(report)
    expect(runHealthCheck).toHaveBeenCalledTimes(1)
  })
})
