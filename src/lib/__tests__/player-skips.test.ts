import { EventEmitter } from "events"
import fs from "fs"
import os from "os"
import path from "path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

/**
 * Skip times (AniSkip) on the way into mpv: looked up while the stream
 * resolves, added before "--" in both launch paths, and never allowed to hold
 * the episode back longer than the cap.
 */
vi.mock("@/lib/log", () => ({ logEvent: () => undefined }))
vi.mock("@/lib/store", () => ({
  readStore: async () => {
    throw new Error("no store") // default playback prefs
  },
}))
let osName: "mac" | "linux" = "mac"
vi.mock("@/lib/platform", () => ({
  currentOs: () => osName,
  findExecutable: (name: string) =>
    name === "mpv" ? "/usr/bin/mpv" : name === "bash" ? "/bin/bash" : null,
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
    const child = Object.assign(new EventEmitter(), {
      pid: 4242,
      exitCode: null,
      signalCode: null,
      unref: () => undefined,
    })
    return child
  },
  execFile: (...args: unknown[]) => {
    const cb = args.at(-1) as (err: Error | null) => void
    cb(new Error("no systemctl here"))
  },
}))
const lookupAnimeIds = vi.fn()
vi.mock("@/lib/anime-ids", () => ({ lookupAnimeIds: (...args: unknown[]) => lookupAnimeIds(...args) }))
const getSkipTimes = vi.fn()
vi.mock("@/lib/aniskip", async (original) => {
  const real = await original<typeof import("@/lib/aniskip")>()
  return { ...real, getSkipTimes: (...args: unknown[]) => getSkipTimes(...args) }
})

const { playTopStream, findSkipTimes, SKIP_LOOKUP_CAP_MS } = await import("@/lib/player")

const SKIP_SCRIPT = path.join(process.cwd(), "scripts", "mpv-skip.lua")
const SKIPS = [
  { kind: "op" as const, start: 85, end: 175 },
  { kind: "ed" as const, start: 1300, end: 1390 },
]

function prepared(imdbId = "tt100", season = 2, episode = 3) {
  return {
    key: `${imdbId}:${season}:${episode}`,
    imdbId,
    season,
    episode,
    playUrl: "http://127.0.0.1:11470/abc/0",
    label: "Test",
    preparedAt: Date.now(),
  }
}

/** The mpv options of the last launch, whichever way mpv was started. */
function lastMpvArgs(): string[] {
  const last = spawned.at(-1)
  if (!last) throw new Error("nothing was launched")
  // Linux runs mpv through the wrapper: bash <wrapper> <mpv args…>
  return last.command === "bash" ? last.args.slice(1) : last.args
}

let runtimeDir: string

beforeEach(() => {
  spawned.length = 0
  lookupAnimeIds.mockReset()
  getSkipTimes.mockReset()
  osName = "mac"
  runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-skip-"))
  // No systemd in here: the Linux wrapper is started directly.
  vi.stubEnv("XDG_RUNTIME_DIR", runtimeDir)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  fs.rmSync(runtimeDir, { recursive: true, force: true })
})

describe("skip times in the mpv launch", () => {
  it("adds the skip script and its ranges before '--' (macOS and Windows: mpv started directly)", async () => {
    lookupAnimeIds.mockResolvedValue({ malId: 5114, anidbId: 1, episodeInEntry: 7 })
    getSkipTimes.mockResolvedValue(SKIPS)
    const result = await playTopStream("tt100", 2, 3, {
      mock: false,
      prepared: prepared(),
      skipIntros: "auto",
    })
    expect(result.ok).toBe(true)
    expect(lookupAnimeIds).toHaveBeenCalledWith("tt100", 2, 3, undefined)
    // The episode's number within its MAL entry, not the season's.
    expect(getSkipTimes).toHaveBeenCalledWith(5114, 7)
    expect(spawned.at(-1)?.command).toBe("/usr/bin/mpv")
    const args = lastMpvArgs()
    const sep = args.indexOf("--")
    expect(args.slice(sep)).toEqual(["--", "http://127.0.0.1:11470/abc/0"])
    expect(args).toContain(`--script=${SKIP_SCRIPT}`)
    const times = args.indexOf("--script-opts-append=nightscreen-skip-times=op:85-175+ed:1300-1390")
    const auto = args.indexOf("--script-opts-append=nightscreen-skip-auto=yes")
    expect(times).toBeGreaterThan(-1)
    expect(auto).toBeGreaterThan(-1)
    expect(Math.max(times, auto)).toBeLessThan(sep)
    // Appended after the subtitle script's options, which they must not replace.
    const subsOpts = args.findIndex((a) => a.startsWith("--script-opts=nightscreen-subs="))
    expect(subsOpts).toBeGreaterThan(-1)
    expect(subsOpts).toBeLessThan(times)
    expect(result.skips).toEqual(SKIPS)
  })

  it("passes the same options through the Linux wrapper", async () => {
    osName = "linux"
    lookupAnimeIds.mockResolvedValue({ malId: 5114, episodeInEntry: 3 })
    getSkipTimes.mockResolvedValue(SKIPS)
    const result = await playTopStream("tt100", 2, 3, {
      mock: false,
      prepared: prepared(),
      skipIntros: "button",
      skipHints: { absoluteEpisode: 15 },
    })
    expect(result.ok).toBe(true)
    expect(lookupAnimeIds).toHaveBeenCalledWith("tt100", 2, 3, { absoluteEpisode: 15 })
    const last = spawned.at(-1)!
    expect(last.command).toBe("bash")
    expect(last.args[0]).toBe(path.join(process.cwd(), "scripts", "mpv-play.sh"))
    const args = lastMpvArgs()
    const sep = args.indexOf("--")
    expect(args.indexOf(`--script=${SKIP_SCRIPT}`)).toBeLessThan(sep)
    expect(args.indexOf("--script-opts-append=nightscreen-skip-auto=no")).toBeLessThan(sep)
    expect(args.indexOf("--script-opts-append=nightscreen-skip-auto=no")).toBeGreaterThan(-1)
  })

  it("doesn't look anything up when skipping is off", async () => {
    const result = await playTopStream("tt100", 2, 3, { mock: false, prepared: prepared(), skipIntros: "off" })
    expect(result.ok).toBe(true)
    expect(lookupAnimeIds).not.toHaveBeenCalled()
    expect(lastMpvArgs().some((a) => a.includes("skip"))).toBe(false)
    expect(result.skips).toBeUndefined()
  })

  it("doesn't look anything up for a film", async () => {
    const result = await playTopStream("tt100", 1, 1, {
      mock: false,
      prepared: prepared("tt100", 1, 1),
      kind: "movie",
      skipIntros: "auto",
    })
    expect(result.ok).toBe(true)
    expect(lookupAnimeIds).not.toHaveBeenCalled()
    expect(lastMpvArgs().some((a) => a.includes("skip"))).toBe(false)
  })

  it("plays without skips when the show has no MAL id", async () => {
    lookupAnimeIds.mockResolvedValue(null)
    const result = await playTopStream("tt100", 2, 3, { mock: false, prepared: prepared(), skipIntros: "auto" })
    expect(result.ok).toBe(true)
    expect(getSkipTimes).not.toHaveBeenCalled()
    expect(lastMpvArgs().some((a) => a.includes("skip"))).toBe(false)
    expect(result.skips).toBeUndefined()
  })

  it("plays without skips when AniSkip has none", async () => {
    lookupAnimeIds.mockResolvedValue({ malId: 1 })
    getSkipTimes.mockResolvedValue([])
    const result = await playTopStream("tt100", 2, 3, { mock: false, prepared: prepared(), skipIntros: "button" })
    expect(getSkipTimes).toHaveBeenCalledWith(1, 3)
    expect(lastMpvArgs().some((a) => a.includes("skip"))).toBe(false)
    expect(result.skips).toBeUndefined()
  })

  it("never waits longer than the cap for a slow lookup", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    lookupAnimeIds.mockReturnValue(new Promise(() => undefined)) // never answers
    const done = playTopStream("tt100", 2, 3, { mock: false, prepared: prepared(), skipIntros: "auto" })
    await vi.advanceTimersByTimeAsync(SKIP_LOOKUP_CAP_MS - 1)
    expect(spawned).toHaveLength(0)
    // The cap, then the usual 150 ms pause after closing the old player.
    await vi.advanceTimersByTimeAsync(1 + 150)
    const result = await done
    expect(result.ok).toBe(true)
    expect(spawned).toHaveLength(1)
    expect(lastMpvArgs().some((a) => a.includes("skip"))).toBe(false)
  })
})

describe("findSkipTimes", () => {
  it("resolves to nothing, never rejects, when the lookup fails", async () => {
    lookupAnimeIds.mockRejectedValue(new Error("boom"))
    await expect(findSkipTimes("tt1", 1, 1)).resolves.toEqual([])
  })
})
