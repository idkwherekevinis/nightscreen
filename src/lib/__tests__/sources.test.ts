import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { AppStore } from "@/lib/types"

let fakeStore: Partial<AppStore> = {}
vi.mock("@/lib/store", () => ({
  readStore: async () => fakeStore,
}))

/** Hostname -> addresses; anything missing fails to resolve. */
let dnsTable: Record<string, string[]> = {}
const lookupMock = vi.fn(async (host: string) => {
  const list = dnsTable[host]
  if (!list) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND" })
  return list.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }))
})
vi.mock("dns/promises", () => ({ lookup: lookupMock, default: { lookup: lookupMock } }))

const {
  NOT_AN_ADDON,
  activeSourceUrls,
  builtInSources,
  checkAddon,
  fetchAddonJson,
  isPrivateAddress,
  normalizeAddonUrl,
  publicSource,
  redactAddonUrl,
  sanitizeSources,
  sourceId,
  sourcesFor,
} = await import("@/lib/sources")

beforeEach(() => {
  dnsTable = { "a.example": ["93.184.215.14"], "b.example": ["2606:4700::1"] }
  lookupMock.mockClear()
})

afterEach(() => {
  fakeStore = {}
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe("builtInSources", () => {
  it("covers general shows and films, with no anime-only tracker lists", () => {
    const urls = builtInSources().map((s) => s.url)
    expect(urls.length).toBeGreaterThan(0)
    for (const url of urls) expect(url).not.toMatch(/nyaa|tokyotosho|anidex|horriblesubs/i)
  })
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
    expect(fetchMock).toHaveBeenCalledWith(
      "https://a.example/cfg/manifest.json",
      expect.objectContaining({ redirect: "manual" }),
    )
  })

  it("rejects an addon without streams", async () => {
    stubFetch(200, { name: "Catalog only", resources: ["catalog", "meta"] })
    expect(await checkAddon("https://a.example")).toMatchObject({ ok: false })
  })

  it("gives one generic answer for HTTP errors, network errors and bad JSON", async () => {
    stubFetch(404, {})
    expect(await checkAddon("https://a.example")).toEqual({ ok: false, error: NOT_AN_ADDON })
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("ECONNREFUSED 10.0.0.1:22") }))
    expect(await checkAddon("https://a.example")).toEqual({ ok: false, error: NOT_AN_ADDON })
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>", { status: 200 })))
    expect(await checkAddon("https://a.example")).toEqual({ ok: false, error: NOT_AN_ADDON })
    expect(await checkAddon("https://nowhere.example")).toEqual({ ok: false, error: NOT_AN_ADDON })
  })
})

describe("addon address checks", () => {
  it("knows private, loopback, link-local, CGNAT and mapped addresses", () => {
    for (const ip of [
      "127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1",
      "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "::", "fc00::1", "fd12::3",
      "fe80::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "not-an-ip",
    ]) {
      expect(isPrivateAddress(ip), ip).toBe(true)
    }
    for (const ip of ["93.184.215.14", "172.32.0.1", "100.128.0.1", "2606:4700::1"]) {
      expect(isPrivateAddress(ip), ip).toBe(false)
    }
  })

  it("refuses an addon whose name resolves to a private address, before fetching", async () => {
    dnsTable["nas.example"] = ["93.184.215.14", "192.168.1.10"]
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)
    expect(await checkAddon("https://nas.example")).toEqual({ ok: false, error: NOT_AN_ADDON })
    expect(await checkAddon("https://127.0.0.1:8080")).toEqual({ ok: false, error: NOT_AN_ADDON })
    expect(await checkAddon("https://[::1]")).toEqual({ ok: false, error: NOT_AN_ADDON })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("checks every redirect hop and stops after three", async () => {
    dnsTable["inner.example"] = ["10.0.0.5"]
    const fetchMock = vi.fn(async (url: string) =>
      url.startsWith("https://a.example")
        ? new Response(null, { status: 302, headers: { location: "https://inner.example/manifest.json" } })
        : new Response("{}", { status: 200 }),
    )
    vi.stubGlobal("fetch", fetchMock)
    await expect(fetchAddonJson("https://a.example/manifest.json", { timeoutMs: 1000 })).rejects.toThrow()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const loop = vi.fn(async () =>
      new Response(null, { status: 301, headers: { location: "/again" } }),
    )
    vi.stubGlobal("fetch", loop)
    await expect(fetchAddonJson("https://a.example/x", { timeoutMs: 1000 })).rejects.toThrow(/redirects/)
    expect(loop).toHaveBeenCalledTimes(4)
  })

  it("follows a redirect to another public host", async () => {
    const fetchMock = vi.fn(async (url: string) =>
      url.startsWith("https://a.example")
        ? new Response(null, { status: 307, headers: { location: "https://b.example/m.json" } })
        : new Response('{"ok":1}', { status: 200 }),
    )
    vi.stubGlobal("fetch", fetchMock)
    expect(await fetchAddonJson("https://a.example/m.json", { timeoutMs: 1000 })).toEqual({ ok: 1 })
  })

  it("refuses a redirect from https down to http", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(null, { status: 302, headers: { location: "http://a.example/m.json" } }),
    )
    vi.stubGlobal("fetch", fetchMock)
    await expect(fetchAddonJson("https://a.example/m.json", { timeoutMs: 1000 })).rejects.toThrow()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("refuses answers over 1 MB", async () => {
    const big = JSON.stringify({ streams: [], pad: "x".repeat(1024 * 1024) })
    // No content-length, so the streamed size is what trips it.
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(big))
        controller.close()
      },
    })
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status: 200 })))
    await expect(fetchAddonJson("https://a.example/s.json", { timeoutMs: 1000 })).rejects.toThrow(/large/)
  })

  it("allows http and LAN addons only with NIGHTSCREEN_ALLOW_LOCAL_ADDONS=1", async () => {
    expect(normalizeAddonUrl("http://192.168.1.5:7000/manifest.json")).toBeNull()
    vi.stubEnv("NIGHTSCREEN_ALLOW_LOCAL_ADDONS", "1")
    expect(normalizeAddonUrl("http://192.168.1.5:7000/manifest.json")).toBe("http://192.168.1.5:7000")
    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"resources":["stream"]}', { status: 200 })))
    expect(await checkAddon("http://192.168.1.5:7000")).toEqual({ ok: true, name: "192.168.1.5" })
    expect(lookupMock).not.toHaveBeenCalled()
  })

  it("trusts addons the owner set in the environment", async () => {
    vi.stubEnv("NIGHTSCREEN_STREAM_ADDONS", "http://127.0.0.1:7000/manifest.json")
    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"resources":["stream"]}', { status: 200 })))
    expect(await checkAddon("http://127.0.0.1:7000")).toMatchObject({ ok: true })
  })
})

describe("redacting addon URLs", () => {
  const rd = "https://torrentio.strem.fun/providers=nyaasi,1337x|sort=qualitysize|realdebrid=ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789ABCDEFGHIJKLMNOP"

  it("hides keys but keeps the host and harmless options", () => {
    const shown = redactAddonUrl(rd)
    expect(shown).not.toContain("ABCDEFGHIJ")
    expect(shown).toBe("https://torrentio.strem.fun/providers=nyaasi,1337x|sort=qualitysize|realdebrid=…")
    expect(redactAddonUrl("https://comet.example/eyJkZWJyaWRBcGlLZXkiOiJzZWNyZXQifQ/manifest.json")).toBe(
      "https://comet.example/…/manifest.json",
    )
    expect(redactAddonUrl("https://a.example/resolve/premiumize/k3y5ecret0000abc/x")).toBe(
      "https://a.example/resolve/premiumize/…/x",
    )
    expect(redactAddonUrl("https://user:pw@a.example/x?key=1#y")).toBe("https://a.example/x")
    expect(redactAddonUrl("https://torrentio.strem.fun")).toBe("https://torrentio.strem.fun")
    expect(redactAddonUrl("nonsense")).toBe("…")
  })

  it("leaves the built-in sources readable", () => {
    for (const source of builtInSources()) expect(redactAddonUrl(source.url)).toBe(source.url)
  })

  it("lets the panel reorder and toggle by id without seeing the URL", () => {
    const stored = [
      { url: rd, name: "RD", enabled: true },
      { url: "https://a.example", enabled: true },
    ]
    const shown = stored.map(publicSource)
    expect(JSON.stringify(shown)).not.toContain("ABCDEFGHIJ")
    expect(shown[0]!.id).toBe(sourceId(rd))
    // What the panel sends back: its rows reversed, one turned off.
    const back = [shown[1], { ...shown[0], enabled: false }]
    expect(sanitizeSources(back, stored)).toEqual([
      { url: "https://a.example", enabled: true },
      { url: rd, name: "RD", enabled: false },
    ])
    // An older panel that drops the id still works through the redacted URL.
    expect(sanitizeSources([{ url: shown[0]!.url, enabled: true }], stored)).toEqual([
      { url: rd, enabled: true },
    ])
    // A redacted URL that matches nothing is dropped, not saved as garbage.
    expect(sanitizeSources([{ url: "https://x.example/…", enabled: true }], stored)).toEqual([])
  })
})

describe("folder rows", () => {
  it("keeps folders out of the addon list and lists the ones turned on", async () => {
    const { activeFolderPaths } = await import("@/lib/sources")
    fakeStore = {
      sources: [
        { kind: "folder", path: "/media/anime", enabled: true },
        { kind: "folder", path: "/media/off", enabled: false },
        { url: "https://a.example", enabled: true },
      ],
    }
    expect(await activeSourceUrls()).toEqual(["https://a.example"])
    expect(await activeFolderPaths()).toEqual(["/media/anime"])
  })

  it("shows a folder's path and keeps addon URLs redacted", async () => {
    const { folderSourceId } = await import("@/lib/sources")
    expect(publicSource({ kind: "folder", path: "/media/anime", enabled: true })).toEqual({
      kind: "folder",
      path: "/media/anime",
      enabled: true,
      id: folderSourceId("/media/anime"),
    })
    expect(folderSourceId("/x")).not.toBe(sourceId("/x"))
  })

  it("keeps stored folders by id or path and drops unchecked new ones", () => {
    const stored = [
      { kind: "folder" as const, path: "/media/anime", enabled: true },
      { url: "https://a.example", enabled: true },
    ]
    const shown = stored.map((row) => publicSource(row))
    expect(sanitizeSources([shown[1], { ...shown[0], enabled: false }], stored)).toEqual([
      { url: "https://a.example", enabled: true },
      { kind: "folder", path: "/media/anime", enabled: false },
    ])
    expect(sanitizeSources([{ kind: "folder", path: "/media/anime" }], stored)).toEqual([
      { kind: "folder", path: "/media/anime", enabled: true },
    ])
    expect(sanitizeSources([{ kind: "folder", path: "/etc" }], stored)).toEqual([])
    expect(
      sanitizeSources([{ kind: "folder", path: "~/new" }], stored, new Map([["~/new", "/home/me/new"]])),
    ).toEqual([{ kind: "folder", path: "/home/me/new", enabled: true }])
    // A folder row can't smuggle in an addon URL, and duplicates collapse.
    expect(
      sanitizeSources(
        [
          { kind: "folder", url: "https://evil.example" },
          { kind: "folder", path: "/media/anime" },
          { kind: "folder", path: "/media/anime" },
        ],
        stored,
      ),
    ).toEqual([{ kind: "folder", path: "/media/anime", enabled: true }])
  })
})
