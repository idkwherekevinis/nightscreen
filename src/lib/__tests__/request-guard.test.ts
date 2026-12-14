import { describe, expect, it } from "vitest"
import { rejectCrossSite } from "@/lib/request-guard"

function req(method: string, headers: Record<string, string>) {
  return new Request("http://127.0.0.1:3847/api/tv", {
    method,
    headers: { host: "127.0.0.1:3847", ...headers },
    body: method === "GET" || method === "DELETE" ? undefined : "{}",
  })
}

describe("rejectCrossSite", () => {
  it("allows the panel itself", () => {
    const r = req("POST", {
      origin: "http://127.0.0.1:3847",
      "content-type": "application/json",
      "sec-fetch-site": "same-origin",
    })
    expect(rejectCrossSite(r)).toBeNull()
  })

  it("allows curl from the helper scripts (no Origin)", () => {
    expect(rejectCrossSite(req("POST", { "content-type": "application/json" }))).toBeNull()
  })

  it("blocks another website posting to the API", () => {
    const r = req("POST", {
      origin: "https://evil.example",
      "content-type": "text/plain",
      "sec-fetch-site": "cross-site",
    })
    expect(rejectCrossSite(r)?.status).toBe(403)
  })

  it("blocks a mismatched Origin even without Sec-Fetch-Site", () => {
    const r = req("POST", { origin: "http://192.168.1.50:8080", "content-type": "application/json" })
    expect(rejectCrossSite(r)?.status).toBe(403)
  })

  it("blocks sandboxed pages (Origin: null)", () => {
    const r = req("POST", { origin: "null", "content-type": "application/json" })
    expect(rejectCrossSite(r)?.status).toBe(403)
  })

  it("requires JSON for writes", () => {
    expect(rejectCrossSite(req("POST", { "content-type": "text/plain" }))?.status).toBe(415)
  })

  it("lets a same-origin DELETE through without a body", () => {
    const r = req("DELETE", { origin: "http://127.0.0.1:3847" })
    expect(rejectCrossSite(r)).toBeNull()
  })

  it("accepts a phone on the LAN using the panel's own address", () => {
    const r = new Request("http://192.168.1.20:3847/api/tv", {
      method: "POST",
      headers: {
        host: "192.168.1.20:3847",
        origin: "http://192.168.1.20:3847",
        "content-type": "application/json",
      },
      body: "{}",
    })
    expect(rejectCrossSite(r)).toBeNull()
  })
})
