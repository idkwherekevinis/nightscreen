import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  KEEP_ENGINES,
  engineOf,
  DEAD_FOR_MS,
  forgetEngines,
  isDead,
  markDead,
  noteCreateOk,
  noteCreateTimeout,
  noteEngine,
  pinPlaying,
  serverLooksBusy,
  releaseEngines,
  trackedEngines,
} from "@/lib/stream-engines"

vi.mock("@/lib/log", () => ({ logEvent: () => undefined }))

const SERVER = "http://127.0.0.1:11470"
const hash = (n: number) => n.toString(16).padStart(40, "0")
let removed: string[] = []

beforeEach(() => {
  forgetEngines()
  removed = []
  vi.stubGlobal("fetch", async (url: string) => {
    removed.push(url)
    return new Response("ok")
  })
})
afterEach(() => vi.unstubAllGlobals())

describe("torrents on the streaming server", () => {
  it("keeps only the newest few and removes the rest", async () => {
    for (let i = 1; i <= KEEP_ENGINES + 2; i++) await noteEngine(SERVER, hash(i))
    expect(trackedEngines()).toEqual([hash(5), hash(4), hash(3)])
    expect(removed).toEqual([`${SERVER}/${hash(1)}/remove`, `${SERVER}/${hash(2)}/remove`])
  })

  it("moves a reused torrent to the front instead of opening it twice", async () => {
    await noteEngine(SERVER, hash(1))
    await noteEngine(SERVER, hash(2))
    await noteEngine(SERVER, hash(1).toUpperCase())
    expect(trackedEngines()).toEqual([hash(1), hash(2)])
    expect(removed).toEqual([])
  })

  it("never removes the torrent mpv is playing", async () => {
    await noteEngine(SERVER, hash(1))
    pinPlaying(SERVER, `${SERVER}/${hash(1)}/0`)
    for (let i = 2; i <= 6; i++) await noteEngine(SERVER, hash(i))
    expect(trackedEngines()).toContain(hash(1))
    expect(removed.some((u) => u.includes(hash(1)))).toBe(false)
  })

  it("removes everything it opened on Stop, and only that", async () => {
    await noteEngine(SERVER, hash(1))
    await noteEngine(SERVER, hash(2))
    await releaseEngines(SERVER)
    expect(removed.sort()).toEqual([`${SERVER}/${hash(1)}/remove`, `${SERVER}/${hash(2)}/remove`])
    expect(trackedEngines()).toEqual([])
  })

  it("doesn't throw when the server is gone", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new Error("ECONNREFUSED")
    })
    for (let i = 1; i <= 5; i++) await expect(noteEngine(SERVER, hash(i))).resolves.toBeUndefined()
    await expect(releaseEngines(SERVER)).resolves.toBeUndefined()
  })

  it("reads the torrent from a streaming-server URL only", () => {
    expect(engineOf(SERVER, `${SERVER}/${hash(7)}/3`)).toBe(hash(7))
    expect(engineOf(SERVER, "https://example.com/video.mkv")).toBeNull()
    expect(engineOf(SERVER, "/home/me/Anime/ep1.mkv")).toBeNull()
  })
})

describe("torrents that stalled", () => {
  it("stay out for a while, then get another chance", () => {
    markDead(hash(9).toUpperCase(), 1000)
    expect(isDead(hash(9), 1000 + 60_000)).toBe(true)
    expect(isDead(hash(9), 1000 + DEAD_FOR_MS + 1)).toBe(false)
    expect(isDead(hash(9), 1000 + 60_000)).toBe(false)
    expect(isDead(undefined)).toBe(false)
  })
})

describe("create timeouts", () => {
  afterEach(() => forgetEngines())

  it("count a torrent as stalled on the second timeout", () => {
    noteCreateTimeout(hash(7))
    expect(isDead(hash(7))).toBe(false)
    noteCreateTimeout(hash(7))
    expect(isDead(hash(7))).toBe(true)
  })

  it("point at the server after three in a row, until a create works", () => {
    noteCreateTimeout(hash(1))
    noteCreateTimeout(hash(2))
    expect(serverLooksBusy()).toBe(false)
    noteCreateTimeout(hash(3))
    expect(serverLooksBusy()).toBe(true)
    noteCreateOk(hash(4))
    expect(serverLooksBusy()).toBe(false)
  })
})
