import { describe, expect, it } from "vitest"
import { safeNextPath } from "@/lib/locked"

describe("safeNextPath", () => {
  it("keeps paths on this app", () => {
    expect(safeNextPath("/remote")).toBe("/remote")
    expect(safeNextPath("/shows/tt1?tab=eps#top")).toBe("/shows/tt1?tab=eps#top")
    expect(safeNextPath("/")).toBe("/")
  })

  it("sends anything that could leave the app to /", () => {
    for (const next of [
      "//evil.example",
      "/\\evil.example",
      "/\\/evil.example",
      "/\t/evil.example",
      "/\n/evil.example",
      "https://evil.example/",
      "javascript:alert(1)",
      "evil.example",
      "",
      undefined,
      null,
      ["/remote", "//evil.example"],
    ]) {
      const out = safeNextPath(next)
      expect(out.startsWith("/") && !out.startsWith("//") && !out.includes("\\"), String(next)).toBe(true)
      expect(new URL(out, "http://tv.local").host, String(next)).toBe("tv.local")
    }
    expect(safeNextPath("/\\evil.example")).toBe("/")
    expect(safeNextPath("/\t/evil.example")).toBe("/")
  })

  it("keeps an encoded tab as harmless path text", () => {
    // Next decodes %09 before the page sees it; if it ever didn't, the
    // encoded form is still a plain same-origin path.
    expect(safeNextPath("/%09/evil.example")).toBe("/%09/evil.example")
  })
})
