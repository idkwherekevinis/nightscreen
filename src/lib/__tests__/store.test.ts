import { promises as fs } from "fs"
import os from "os"
import path from "path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

let dir: string
let cwd: string

beforeEach(async () => {
  cwd = process.cwd()
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "nightscreen-store-"))
  await fs.mkdir(path.join(dir, "data"))
  process.chdir(dir)
  vi.resetModules()
})

afterEach(async () => {
  vi.restoreAllMocks()
  process.chdir(cwd)
  await fs.rm(dir, { recursive: true, force: true })
})

describe("store", () => {
  it("retains saved schedules and separate catalog overrides across store updates", async () => {
    const { readStore, updateStore } = await import("@/lib/store")
    const lineup = { channelId: null, entries: [], reserve: [], revision: 8, updatedAt: new Date().toISOString() }
    await updateStore((s) => {
      s.lineups = [lineup]
      s.upcomingMatches = { abc: "anilist:123" }
    })
    await updateStore((s) => { s.policy.lineupHours = 6 })
    expect(await readStore()).toMatchObject({
      lineups: [lineup], upcomingMatches: { abc: "anilist:123" }, policy: { lineupHours: 6 },
    })
  })

  it("creates the store once when many readers start together", async () => {
    await fs.writeFile(
      path.join(dir, "data", "default-shelf.json"),
      JSON.stringify({ shows: [{ id: "a", imdbId: "tt1", name: "A", enabled: true }] }),
    )
    const { readStore } = await import("@/lib/store")
    const stores = await Promise.all(Array.from({ length: 10 }, () => readStore()))
    expect(stores.every((s) => s.shows.length === 1)).toBe(true)
    const leftovers = (await fs.readdir(path.join(dir, "data"))).filter((f) => f.endsWith(".tmp"))
    expect(leftovers).toEqual([])
  })

  it("loads a store.json from before smart shuffle, per-show settings and Up next", async () => {
    const old = {
      shows: [{ id: "a", imdbId: "tt1", name: "A", enabled: true, weight: 1 }],
      policy: { bingeCount: 3, mode: "random-episode", skipSpecials: true },
      runtime: { running: false, nowPlaying: null, bingeRemaining: 0, recentLaunches: [] },
      progress: { a: "tt1:1:2" },
    }
    await fs.writeFile(path.join(dir, "data", "store.json"), JSON.stringify(old))
    const { readStore } = await import("@/lib/store")
    const store = await readStore()
    expect(store.history).toEqual({})
    expect(store.policy.upNext).toBe(true)
    expect(store.policy.lineupHours).toBe(4)
    expect(store.shows[0]).toEqual(old.shows[0])
    expect(store.progress).toEqual(old.progress)
  })

  it("gives now playing and the resume point from before labels a label", async () => {
    const point = { showId: "f", season: 1, episode: 1, episodeName: "Film", episodeId: "tt2:1:1" }
    await fs.writeFile(
      path.join(dir, "data", "store.json"),
      JSON.stringify({
        shows: [{ id: "f", imdbId: "tt2", name: "Film", kind: "movie", year: "1999", enabled: true }],
        runtime: { running: true, nowPlaying: point, resume: { ...point, showId: "gone", episode: 4 } },
      }),
    )
    const { readStore } = await import("@/lib/store")
    const { runtime } = await readStore()
    expect(runtime.nowPlaying?.label).toBe("Film · 1999")
    expect(runtime.resume?.label).toBe("S1E4")
  })

  it("loads a store.json from before channels as Everything, and the default shelf unchanged", async () => {
    const old = {
      shows: [{ id: "a", imdbId: "tt1", name: "A", enabled: true, weight: 1 }],
      policy: { bingeCount: 3, mode: "random-episode", skipSpecials: true },
      runtime: { running: false, nowPlaying: null, bingeRemaining: 0, recentLaunches: [] },
      progress: {},
    }
    await fs.writeFile(path.join(dir, "data", "store.json"), JSON.stringify(old))
    const { readStore } = await import("@/lib/store")
    const { activeChannel } = await import("@/lib/channels")
    const store = await readStore()
    expect(store).not.toHaveProperty("channels")
    expect(store.runtime.activeChannelId).toBeUndefined()
    expect(activeChannel(store)).toBeNull()

    const shelf = JSON.parse(await fs.readFile(path.join(cwd, "data", "default-shelf.json"), "utf8"))
    await fs.rm(path.join(dir, "data", "store.json"))
    await fs.writeFile(path.join(dir, "data", "default-shelf.json"), JSON.stringify(shelf))
    vi.resetModules()
    const seeded = await (await import("@/lib/store")).readStore()
    expect(seeded.shows).toEqual(shelf.shows)
    expect(seeded).not.toHaveProperty("channels")
  })

  it("keeps channels and the active one, and cleans up bad entries", async () => {
    const saved = {
      shows: [{ id: "a", imdbId: "tt1", name: "A", enabled: true, weight: 1 }],
      channels: [
        { id: "ch-1", name: "Comfy", showIds: ["tt1", "tt404"], order: "inOrder" },
        { id: "ch-2", name: "", showIds: [] },
        "junk",
      ],
      runtime: { running: false, nowPlaying: null, bingeRemaining: 0, recentLaunches: [], activeChannelId: "ch-1" },
    }
    await fs.writeFile(path.join(dir, "data", "store.json"), JSON.stringify(saved))
    const { readStore } = await import("@/lib/store")
    const store = await readStore()
    expect(store.channels).toEqual([{ id: "ch-1", name: "Comfy", showIds: ["tt1"], order: "inOrder" }])
    expect(store.runtime.activeChannelId).toBe("ch-1")
  })

  it("drops play history entries that aren't finite times", async () => {
    const store = {
      shows: [],
      history: {
        a: { "tt1:1:1": 1000, "tt1:1:2": "soon", "tt1:1:3": null, "tt1:1:4": 2000 },
        b: "broken",
        c: [1, 2],
      },
    }
    await fs.writeFile(path.join(dir, "data", "store.json"), JSON.stringify(store))
    const { readStore } = await import("@/lib/store")
    expect((await readStore()).history).toEqual({ a: { "tt1:1:1": 1000, "tt1:1:4": 2000 } })
  })

  it("doesn't lose updates made at the same time", async () => {
    const { updateStore, readStore } = await import("@/lib/store")
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        updateStore((s) => {
          s.progress[`show-${i}`] = `ep-${i}`
        }),
      ),
    )
    const store = await readStore()
    expect(Object.keys(store.progress)).toHaveLength(20)
  })

  it("keeps saving after one write fails", async () => {
    const { updateStore, readStore } = await import("@/lib/store")
    await readStore() // seed the file

    const original = fs.rename
    const spy = vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("disk full"))
    await expect(
      updateStore((s) => {
        s.progress.a = "1"
      }),
    ).rejects.toThrow("disk full")
    spy.mockImplementation(original)

    await updateStore((s) => {
      s.progress.b = "2"
    })
    const store = await readStore()
    expect(store.progress.b).toBe("2")
  })

  it("sets an unreadable store.json aside and starts from the defaults", async () => {
    await fs.writeFile(path.join(dir, "data", "store.json"), '{"shows": [oops')
    const { readStore } = await import("@/lib/store")
    const store = await readStore()
    expect(store.shows).toEqual([])
    const files = await fs.readdir(path.join(dir, "data"))
    const copies = files.filter((f) => f.startsWith("store.json.corrupt-"))
    expect(copies).toHaveLength(1)
    expect(await fs.readFile(path.join(dir, "data", copies[0]!), "utf8")).toBe('{"shows": [oops')
    // The new store.json is valid again.
    JSON.parse(await fs.readFile(path.join(dir, "data", "store.json"), "utf8"))
  })

  it.skipIf(process.platform === "win32")("keeps store.json private to this user", async () => {
    const { updateStore } = await import("@/lib/store")
    await updateStore((s) => {
      s.progress.a = "1"
    })
    const mode = (await fs.stat(path.join(dir, "data", "store.json"))).mode & 0o777
    expect(mode).toBe(0o600)
  })

  it("shares one write queue between copies of the module", async () => {
    // The production build bundles store.ts more than once.
    const first = await import("@/lib/store")
    vi.resetModules()
    const second = await import("@/lib/store")
    expect(second).not.toBe(first)
    await first.readStore()
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        (i % 2 ? first : second).updateStore((s) => {
          s.progress[`show-${i}`] = `ep-${i}`
        }),
      ),
    )
    const store = await first.readStore()
    expect(Object.keys(store.progress)).toHaveLength(20)
  })
})
