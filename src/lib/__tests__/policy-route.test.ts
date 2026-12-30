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
const refreshed: AppStore[] = []
vi.mock("@/lib/orchestrator", () => ({
  clearEpisodeCache: () => undefined,
  refreshPresence: (store: AppStore) => {
    refreshed.push(store)
  },
}))
let presenceStops = 0
vi.mock("@/lib/discord", () => ({
  stopPresence: () => {
    presenceStops += 1
  },
}))
const stayAwakeCalls: boolean[] = []
vi.mock("@/lib/stremio", () => ({
  setStayAwake: async (on: boolean) => {
    stayAwakeCalls.push(on)
    return ""
  },
}))

const { GET, PUT } = await import("@/app/api/policy/route")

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
  stayAwakeCalls.length = 0
  refreshed.length = 0
  presenceStops = 0
})

describe("PUT /api/policy", () => {
  it("accepts only supported lineup lengths", async () => {
    expect(memStore.policy.lineupHours).toBe(4)
    await put({ lineupHours: 6 })
    await put({ lineupHours: 5 })
    expect(memStore.policy.lineupHours).toBe(6)
  })

  it("checks a new token once and redacts both reads and writes", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
    vi.stubGlobal("fetch", fetch)
    try {
      const saved = await put({ tmdbKey: "secret-token" })
      expect(fetch).toHaveBeenCalledWith("https://api.themoviedb.org/3/configuration",
        expect.objectContaining({ headers: { Authorization: "Bearer secret-token" } }))
      await put({ bingeCount: 2 })
      const read = await GET(new Request("http://localhost/api/policy"))
      for (const response of [saved, read]) {
        const { policy } = await response.json()
        expect(policy.tmdbKeySet).toBe(true)
        expect(policy).not.toHaveProperty("tmdbKey")
      }
      expect(fetch).toHaveBeenCalledTimes(1)
      const rejected = await put({ tmdbKey: "invalid" })
      expect(rejected.status).toBe(400)
      expect(await rejected.json()).toEqual({ error: "invalid_tmdb_key" })
      expect(memStore.policy.tmdbKey).toBe("secret-token")
      expect((await (await put({ tmdbKey: "" })).json()).policy.tmdbKeySet).toBe(false)
      expect(memStore.policy.tmdbKey).toBeUndefined()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("saves a v3 API key after checking configuration with api_key", async () => {
    const key = "a".repeat(32)
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({}))
    vi.stubGlobal("fetch", fetch)
    try {
      const saved = await put({ tmdbKey: key })
      expect(saved.status).toBe(200)
      expect(fetch).toHaveBeenCalledWith(
        `https://api.themoviedb.org/3/configuration?api_key=${key}`,
        expect.objectContaining({
          headers: {},
          cache: "no-store",
          redirect: "error",
        }),
      )
      expect(memStore.policy.tmdbKey).toBe(key)
      const { policy } = await saved.json()
      expect(policy.tmdbKeySet).toBe(true)
      expect(policy).not.toHaveProperty("tmdbKey")
    } finally {
      vi.unstubAllGlobals()
    }
  })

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

  it("takes the original audio language, cleaned, and lets it be cleared", async () => {
    await put({ originalAudio: " fra , fr ;x " })
    expect(memStore.policy.originalAudio).toBe("fra,fr")
    await put({ originalAudio: "" })
    expect(memStore.policy.originalAudio).toBe("")
  })

  it("ignores an unknown audio choice", async () => {
    await put({ audioPreference: "klingon" })
    expect(memStore.policy.audioPreference).toBe("original")
  })

  it("shortens the binge under way when the binge count goes down", async () => {
    memStore.policy.bingeCount = 6
    memStore.runtime.bingeRemaining = 5
    await put({ bingeCount: 2 })
    expect(memStore.runtime.bingeRemaining).toBe(1)
  })

  it("keeps a playing show's own binge count when Behavior's goes down", async () => {
    memStore.shows = [
      {
        id: "a",
        imdbId: "tt1",
        name: "A",
        runtimeMinutes: 24,
        enabled: true,
        weight: 1,
        episodeCount: 12,
        addedAt: "2026-01-01T00:00:00.000Z",
        bingeCount: 6,
      },
    ]
    memStore.runtime.nowPlaying = { showId: "a" } as AppStore["runtime"]["nowPlaying"]
    memStore.runtime.bingeRemaining = 4
    await put({ bingeCount: 1 })
    expect(memStore.runtime.bingeRemaining).toBe(4)
  })

  it("keeps the active channel's binge count when another Behavior setting changes", async () => {
    memStore.shows = [
      {
        id: "a",
        imdbId: "tt1",
        name: "A",
        runtimeMinutes: 24,
        enabled: true,
        weight: 1,
        episodeCount: 12,
        addedAt: "2026-01-01T00:00:00.000Z",
      },
    ]
    memStore.policy.bingeCount = 1
    memStore.channels = [{ id: "ch-a", name: "Comfy", showIds: ["tt1"], bingeCount: 4 }]
    memStore.runtime.activeChannelId = "ch-a"
    memStore.runtime.nowPlaying = { showId: "a" } as AppStore["runtime"]["nowPlaying"]
    memStore.runtime.bingeRemaining = 3
    await put({ skipFiller: true })
    expect(memStore.runtime.bingeRemaining).toBe(3)
  })

  it("turns Up next off and on", async () => {
    expect(memStore.policy.upNext).toBe(true)
    await put({ upNext: false })
    expect(memStore.policy.upNext).toBe(false)
    await put({ upNext: "no" })
    expect(memStore.policy.upNext).toBe(false)
  })

  it("releases stay-awake right away when it's turned off while TV mode runs", async () => {
    memStore.runtime.running = true
    await put({ stayAwake: false })
    expect(stayAwakeCalls).toEqual([false])
  })

  it("leaves stay-awake alone while TV mode is off", async () => {
    await put({ stayAwake: false })
    expect(stayAwakeCalls).toEqual([])
  })

  it("keeps Discord presence off by default and takes only true or false", async () => {
    expect(DEFAULT_POLICY.discordPresence).toBe(false)
    await put({ discordPresence: "yes" })
    expect(memStore.policy.discordPresence).toBe(false)
    expect(refreshed).toHaveLength(0)
  })

  it("puts the presence up when Discord is turned on, and closes it when turned off", async () => {
    await put({ discordPresence: true })
    expect(memStore.policy.discordPresence).toBe(true)
    expect(refreshed).toHaveLength(1)
    expect(refreshed[0]!.policy.discordPresence).toBe(true)
    expect(presenceStops).toBe(0)

    await put({ discordPresence: true }) // no change: nothing to do
    expect(refreshed).toHaveLength(1)

    await put({ discordPresence: false })
    expect(memStore.policy.discordPresence).toBe(false)
    expect(presenceStops).toBe(1)
  })

  it("leaves Discord alone when other settings change", async () => {
    await put({ upNext: false })
    expect(refreshed).toHaveLength(0)
    expect(presenceStops).toBe(0)
  })

  it("takes off, button or auto for skipping openings, and nothing else", async () => {
    expect(DEFAULT_POLICY.skipIntros).toBe("button")
    await put({ skipIntros: "auto" })
    expect(memStore.policy.skipIntros).toBe("auto")
    await put({ skipIntros: "off" })
    expect(memStore.policy.skipIntros).toBe("off")
    await put({ skipIntros: "always" })
    expect(memStore.policy.skipIntros).toBe("off")
    await put({ skipIntros: true })
    expect(memStore.policy.skipIntros).toBe("off")
    await put({ skipIntros: "button" })
    expect(memStore.policy.skipIntros).toBe("button")
  })
})
