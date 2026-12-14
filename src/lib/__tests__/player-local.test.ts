import { EventEmitter } from "events"
import fs from "fs"
import os from "os"
import path from "path"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { DEFAULT_POLICY, type AppStore } from "@/lib/types"

/**
 * Your own files: asked before any addon, played by path without Stremio's
 * streaming server, and a local path reaches mpv only with the flag a folder
 * scan sets.
 */
vi.mock("@/lib/log", () => ({ logEvent: () => undefined }))
let store: AppStore
vi.mock("@/lib/store", () => ({ readStore: async () => store }))
vi.mock("@/lib/platform", () => ({
  currentOs: () => "mac",
  findExecutable: (name: string) => (name === "mpv" ? "/usr/bin/mpv" : null),
  isPidAlive: () => false,
  killProcessTree: async () => undefined,
  macStremioApp: () => null,
}))
vi.mock("@/lib/mpv-ipc", () => ({
  mpvCommand: async () => {
    throw new Error("no mpv")
  },
  mpvSocketPath: () => "/tmp/nightscreen-test.sock",
}))
const spawned: { command: string; args: string[] }[] = []
vi.mock("child_process", () => ({
  spawn: (command: string, args: string[]) => {
    spawned.push({ command, args })
    return Object.assign(new EventEmitter(), { pid: 4242, exitCode: null, signalCode: null, unref: () => undefined })
  },
  execFile: (...args: unknown[]) => {
    const cb = args.at(-1) as (err: Error | null) => void
    cb(new Error("no systemctl here"))
  },
}))
vi.mock("dns/promises", () => {
  const lookup = async () => [{ address: "93.184.215.14", family: 4 }]
  return { lookup, default: { lookup } }
})
const cinemetaCalls: string[] = []
vi.mock("@/lib/cinemeta", () => ({
  getSeriesMeta: async (id: string) => {
    cinemetaCalls.push(id)
    return { id, name: "x", videos: [] }
  },
  episodesFromMeta: () => [
    ...Array.from({ length: 25 }, (_, i) => ({ id: `s1e${i + 1}`, season: 1, episode: i + 1, name: "" })),
    ...Array.from({ length: 12 }, (_, i) => ({ id: `s2e${i + 1}`, season: 2, episode: i + 1, name: "" })),
  ],
}))

const { prepareTopStream, launchPreparedStream } = await import("@/lib/player")
const { limitToLocalEpisodes, localEpisodesFor } = await import("@/lib/streams")
const { clearFolderCache } = await import("@/lib/local-library")

let dir: string
let lib: string
const fetched: string[] = []
const realFetch = globalThis.fetch

function makeStore(sources: AppStore["sources"], policy: Partial<AppStore["policy"]> = {}): AppStore {
  return {
    shows: [
      { id: "tt1", imdbId: "tt1", name: "Frieren: Beyond Journey's End", runtimeMinutes: 24, enabled: true, weight: 1, episodeCount: 28, addedAt: "" },
      { id: "tt2", imdbId: "tt2", name: "Attack on Titan", runtimeMinutes: 24, enabled: true, weight: 1, episodeCount: 37, addedAt: "" },
      { id: "tt3", imdbId: "tt3", name: "Your Name.", kind: "movie", year: "2016", runtimeMinutes: 106, enabled: true, weight: 1, episodeCount: 1, addedAt: "" },
    ],
    sources,
    policy: { ...DEFAULT_POLICY, ...policy },
    runtime: { running: false, nowPlaying: null, bingeRemaining: 0, recentLaunches: [] },
    progress: {},
  }
}

beforeAll(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "ns-local-")))
  lib = path.join(dir, "Anime")
  const touch = (rel: string, bytes = 10) => {
    const file = path.join(lib, rel)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, Buffer.alloc(bytes))
  }
  touch("Frieren/[SubsPlease] Frieren - 12 (480p).mkv", 10)
  touch("Frieren/[SubsPlease] Frieren - 12 (1080p).mkv", 20)
  touch("Frieren/[SubsPlease] Frieren - 13 (1080p).mkv")
  touch("Attack on Titan/Attack on Titan - 26.mkv")
  touch("Your Name (2016).mp4")
  fs.writeFileSync(path.join(dir, "notes.txt"), "x")
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input)
    fetched.push(url)
    if (url.endsWith("/stats.json")) return new Response("{}")
    if (url.includes("/stream/")) {
      return new Response(JSON.stringify({ streams: [{ url: "https://cdn.example/ep.mkv", title: "1080p" }] }))
    }
    return new Response("{}", { status: 404 })
  }) as typeof fetch
})

afterAll(() => {
  globalThis.fetch = realFetch
  fs.rmSync(dir, { recursive: true, force: true })
})

beforeEach(() => {
  fetched.length = 0
  spawned.length = 0
  cinemetaCalls.length = 0
  clearFolderCache()
  store = makeStore([
    { url: "https://addon.example", enabled: true },
    { kind: "folder", path: lib, enabled: true },
  ])
})

describe("folder sources in stream resolution", () => {
  it("plays your own file first, without addons or the streaming server", async () => {
    const prepared = await prepareTopStream("tt1", 1, 12)
    expect(prepared).toMatchObject({
      local: true,
      // The better of two copies.
      playUrl: path.join(lib, "Frieren", "[SubsPlease] Frieren - 12 (1080p).mkv"),
      label: "[SubsPlease] Frieren - 12 (1080p).mkv",
    })
    expect(fetched).toEqual([])
  })

  it("places an absolute number with the show's episode list", async () => {
    const prepared = await prepareTopStream("tt2", 2, 1)
    expect(prepared?.playUrl).toBe(path.join(lib, "Attack on Titan", "Attack on Titan - 26.mkv"))
    expect(cinemetaCalls).toEqual(["tt2"])
  })

  it("finds a film by its name", async () => {
    const prepared = await prepareTopStream("tt3", 1, 1, "movie")
    expect(prepared).toMatchObject({ local: true, playUrl: path.join(lib, "Your Name (2016).mp4") })
  })

  it("asks the addons when no file matches", async () => {
    const prepared = await prepareTopStream("tt1", 1, 20)
    expect(prepared).toMatchObject({ playUrl: "https://cdn.example/ep.mkv" })
    expect(prepared?.local).toBeUndefined()
    expect(fetched.some((url) => url.startsWith("https://addon.example/stream/series/"))).toBe(true)
  })

  it("leaves a turned-off folder alone", async () => {
    store = makeStore([
      { url: "https://addon.example", enabled: true },
      { kind: "folder", path: lib, enabled: false },
    ])
    const prepared = await prepareTopStream("tt1", 1, 12)
    expect(prepared?.local).toBeUndefined()
  })
})

describe("launching a local file", () => {
  const prepared = (playUrl: string, local?: boolean) => ({
    key: "tt1:1:12",
    imdbId: "tt1",
    season: 1,
    episode: 12,
    playUrl,
    label: "Frieren 12",
    preparedAt: Date.now(),
    ...(local === undefined ? {} : { local }),
  })

  it("hands mpv the path after '--' when a folder scan found it", async () => {
    const file = path.join(lib, "Frieren", "[SubsPlease] Frieren - 13 (1080p).mkv")
    const result = await launchPreparedStream(prepared(file, true))
    expect(result.ok).toBe(true)
    const args = spawned.at(-1)!.args
    expect(args.slice(args.indexOf("--"))).toEqual(["--", file])
  })

  it("refuses a local path without the flag (addon data stays http only)", async () => {
    const file = path.join(lib, "Frieren", "[SubsPlease] Frieren - 13 (1080p).mkv")
    const result = await launchPreparedStream(prepared(file))
    expect(result.ok).toBe(false)
    expect(spawned).toHaveLength(0)
  })

  it("refuses odd paths even with the flag", async () => {
    for (const bad of [
      "--script=/tmp/x.lua",
      "Frieren/x.mkv",
      path.join(dir, "notes.txt"),
      path.join(lib, "missing.mkv"),
      "https://cdn.example/ep.mkv",
    ]) {
      const result = await launchPreparedStream(prepared(bad, true))
      expect(result.ok).toBe(false)
    }
    expect(spawned).toHaveLength(0)
  })
})

describe("episodes worth picking", () => {
  const eps = [
    { season: 1, episode: 12 },
    { season: 1, episode: 13 },
    { season: 1, episode: 14 },
  ]
  const frieren = () => store.shows[0]!

  it("counts a show's files", async () => {
    const found = await localEpisodesFor(frieren())
    expect(found.files).toBe(3)
    expect([...found.episodes].sort()).toEqual(["1:12", "1:13"])
  })

  it("changes nothing while addons are on and localOnly is off", async () => {
    expect(await limitToLocalEpisodes(frieren(), eps)).toEqual(eps)
  })

  it("keeps local episodes only with localOnly, or with no addon on", async () => {
    store = makeStore(store.sources, { localOnly: true })
    expect(await limitToLocalEpisodes(frieren(), eps)).toEqual(eps.slice(0, 2))
    store = makeStore([{ kind: "folder", path: lib, enabled: true }])
    expect(await limitToLocalEpisodes(frieren(), eps)).toEqual(eps.slice(0, 2))
  })

  it("passes over a show with no files when only folders are on", async () => {
    store = makeStore([{ kind: "folder", path: lib, enabled: true }])
    const other = { ...frieren(), id: "tt9", imdbId: "tt9", name: "Monster" }
    expect(await limitToLocalEpisodes(other, eps)).toEqual([])
    // ...but keeps it with localOnly while addons can still find it.
    store = makeStore([{ url: "https://addon.example", enabled: true }, { kind: "folder", path: lib, enabled: true }], { localOnly: true })
    expect(await limitToLocalEpisodes(other, eps)).toEqual(eps)
  })
})
