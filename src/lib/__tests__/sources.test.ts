import { afterEach, describe, expect, it, vi } from "vitest"
import type { AppStore } from "@/lib/types"

let fakeStore: Partial<AppStore> = {}
vi.mock("@/lib/store", () => ({
  readStore: async () => fakeStore,
}))

const {
  activeSourceUrls,
  builtInSources,
  checkAddon,
  normalizeAddonUrl,
  sanitizeSources,
  sourcesFor,
} = await import("@/lib/sources")

afterEach(() => {
  fakeStore = {}
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe("normalizeAddonUrl", () => {
  it("turns install and manifest links into a base URL", () => {
    expect(normalizeAddonUrl("https://addon.example/manifest.json")).toBe(
      "https://addon.example",
    )
    expect(normalizeAddonUrl("stremio://addon.example/cfg/manifest.json")).toBe(
      "https://addon.example/cfg",
    )
    expect(normalizeAddonUrl("  https://addon.example/a|b/  ")).toBe(
      "https://addon.example/a|b",
    )
  })

  it("drops query strings and fragments", () => {
    expect(normalizeAddonUrl("https://addon.example/x/manifest.json?y=1#z")).toBe(
      "https://addon.example/x",
    )
  })

  it("rejects things that aren't web addon links", () => {
    expect(normalizeAddonUrl("")).toBeNull()
    expect(normalizeAddonUrl("not a url")).toBeNull()
    expect(normalizeAddonUrl("file:///etc/passwd")).toBeNull()
    expect(normalizeAddonUrl("javascript:alert(1)")).toBeNull()
    expect(normalizeAddonUrl("https://user:pw@addon.example")).toBeNull()
    expect(normalizeAddonUrl(`https://a.example/${"x".repeat(700)}`)).toBeNull()
  })
})

describe("sanitizeSources", () => {
  it("keeps valid rows, normalizes URLs and removes duplicates", () => {
    const out = sanitizeSources([
      { url: "https://a.example/manifest.json", enabled: true, name: " A " },
      { url: "https://a.example", enabled: false },
      { url: "ftp://b.example", enabled: true },
      { url: "https://c.example", enabled: false, extra: "ignored" },
      "junk",
    ])
    expect(out).toEqual([
      { url: "https://a.example", enabled: true, name: "A" },
      { url: "https://c.example", enabled: false },
    ])
  })

  it("rejects a non-list", () => {
    expect(sanitizeSources({})).toBeNull()
  })
})

describe("active sources", () => {
  it("uses the built-in list until the panel saves one", async () => {
    expect(sourcesFor({}).usingDefaults).toBe(true)
    expect(await activeSourceUrls()).toEqual(builtInSources().map((s) => s.url))
  })

  it("uses only the enabled panel sources, in order, after env addons", async () => {
    vi.stubEnv("NIGHTSCREEN_STREAM_ADDONS", "https://env.example/manifest.json")
    fakeStore = {
      sources: [
        { url: "https://b.example", enabled: true },
        { url: "https://off.example", enabled: false },
        { url: "https://a.example", enabled: true },
      ],
    }
    expect(await activeSourceUrls()).toEqual([
      "https://env.example",
      "https://b.example",
      "https://a.example",
    ])
  })

  it("an empty saved list means no sources, not the defaults", async () => {
    fakeStore = { sources: [] }
    expect(sourcesFor(fakeStore).usingDefaults).toBe(false)
    expect(await activeSourceUrls()).toEqual([])
  })
})

describe("checkAddon", () => {
  function stubFetch(status: number, body: unknown) {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify(body), { status }),
    )
    vi.stubGlobal("fetch", fetchMock)
    return fetchMock
  }

  it("accepts an addon that serves streams", async () => {
    const fetchMock = stubFetch(200, { name: "My Addon", resources: ["catalog", { name: "stream" }] })
    expect(await checkAddon("https://a.example/cfg")).toEqual({ ok: true, name: "My Addon" })
    expect(fetchMock).toHaveBeenCalledWith("https://a.example/cfg/manifest.json", expect.anything())
  })

  it("rejects an addon without streams", async () => {
    stubFetch(200, { name: "Catalog only", resources: ["catalog", "meta"] })
    expect(await checkAddon("https://a.example")).toMatchObject({ ok: false })
  })

  it("reports an HTTP error", async () => {
    stubFetch(404, {})
    expect(await checkAddon("https://a.example")).toEqual({
      ok: false,
      error: "That addon answered 404",
    })
  })
})
