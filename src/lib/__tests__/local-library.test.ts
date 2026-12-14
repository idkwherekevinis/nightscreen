import fs from "fs"
import os from "os"
import path from "path"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import {
  assignFiles,
  clearFolderCache,
  episodeForFile,
  filesForEpisode,
  getFolderScan,
  isInside,
  isPlayableLocalFile,
  localEpisodeKeys,
  normalizeTitle,
  parseFileName,
  parseVideoPath,
  scanFolder,
  showNameKeys,
  summarizeFolders,
  validateFolderPath,
  type LocalFile,
} from "@/lib/local-library"
import type { AllowlistedShow } from "@/lib/types"

function show(id: string, name: string, extra: Partial<AllowlistedShow> = {}): AllowlistedShow {
  return {
    id,
    imdbId: id,
    name,
    runtimeMinutes: 24,
    enabled: true,
    weight: 1,
    episodeCount: 12,
    addedAt: "2026-01-01T00:00:00.000Z",
    ...extra,
  }
}

function files(...rels: string[]): LocalFile[] {
  return rels.map((rel) => ({ path: `/lib/${rel}`, rel, size: 1000 }))
}

/** Seasons as episode counts: [25, 12] → S1E1..S1E25, S2E1..S2E12. */
function seasons(...counts: number[]) {
  return counts.flatMap((count, i) =>
    Array.from({ length: count }, (_, e) => ({ season: i + 1, episode: e + 1 })),
  )
}

describe("normalizeTitle", () => {
  it("drops punctuation, case, accents and a leading 'the'", () => {
    expect(normalizeTitle("Frieren: Beyond Journey's End")).toBe("frieren beyond journeys end")
    expect(normalizeTitle("The Apothecary Diaries")).toBe("apothecary diaries")
    expect(normalizeTitle("Pokémon")).toBe("pokemon")
    expect(normalizeTitle("Re:ZERO -Starting Life-")).toBe("re zero starting life")
    expect(normalizeTitle("Spy x Family & Friends")).toBe("spy x family and friends")
  })
})

describe("parseFileName", () => {
  const cases: Array<[string, Partial<ReturnType<typeof parseFileName>>]> = [
    ["[SubsPlease] Frieren - 12 (1080p) [ABCD1234].mkv", { title: "frieren", number: 12 }],
    ["One.Piece.S01E004.1080p.WEB.x264.mkv", { title: "one piece", season: 1, episode: 4 }],
    ["Vinland Saga S02E03.mkv", { title: "vinland saga", season: 2, episode: 3 }],
    ["Your Name (2016).mkv", { title: "your name", year: 2016 }],
    ["Your.Name.2016.1080p.BluRay.x265.mkv", { title: "your name", year: 2016 }],
    ["Attack on Titan - 75.mkv", { title: "attack on titan", number: 75 }],
    ["[Group] Show Name 2nd Season - 03.mkv", { title: "show name", season: 2, number: 3 }],
    ["[Erai-raws] Spy x Family Season 2 - 05 [1080p][Multiple Subtitle].mkv", { title: "spy x family", season: 2, number: 5 }],
    ["Show Name S2 - 07v2.mkv", { title: "show name", season: 2, number: 7 }],
    ["Cowboy Bebop 1x05 Ballad of Fallen Angels.avi", { title: "cowboy bebop", season: 1, episode: 5 }],
    ["Mushishi - Season 1 Episode 04.mp4", { title: "mushishi", season: 1, episode: 4 }],
    ["Monster Ep 04.mkv", { title: "monster", number: 4 }],
    ["Monster Episode 4.mkv", { title: "monster", number: 4 }],
    ["Monster E04.mkv", { title: "monster", number: 4 }],
    ["Episode 07.mkv", { title: "", number: 7 }],
    ["07.mkv", { title: "", number: 7 }],
    ["Mob Psycho 100 - 01.mkv", { title: "mob psycho 100", number: 1 }],
    ["Steins;Gate 0 - 05 [BD 1080p HEVC FLAC].mkv", { title: "steins gate 0", number: 5 }],
    ["86 - Eighty Six - 03.mkv", { title: "86 eighty six", number: 3 }],
    ["Bleach.S01E01-E02.720p.HDTV.mkv", { title: "bleach", season: 1, episode: 1 }],
    ["[Judas] Kimetsu no Yaiba - S03E11 [1080p][HEVC x265 10bit][Dual-Audio].mkv", { title: "kimetsu no yaiba", season: 3, episode: 11 }],
    ["Haikyu!! 03.mkv", { title: "haikyu", number: 3 }],
    ["Akira (1988) [BDRip 1080p].mkv", { title: "akira", year: 1988 }],
  ]
  for (const [name, want] of cases) {
    it(name, () => {
      expect(parseFileName(name)).toMatchObject({ extra: false, ...want })
    })
  }

  it("keeps a show name that ends in a number whole", () => {
    expect(parseFileName("Mob Psycho 100.mkv")).toMatchObject({ title: "mob psycho 100" })
    expect(parseFileName("Mob Psycho 100.mkv").number).toBeUndefined()
  })

  it("marks openings, endings and samples as extras", () => {
    expect(parseFileName("[Group] Frieren - NCOP 01 (1080p).mkv").extra).toBe(true)
    expect(parseFileName("Frieren NCED.mkv").extra).toBe(true)
    expect(parseFileName("sample-show.s01e01.mkv").extra).toBe(true)
  })

  it("doesn't read a resolution or codec as an episode", () => {
    const parsed = parseFileName("Show Name - 1920x1080 x264.mkv")
    expect(parsed.episode).toBeUndefined()
  })
})

describe("parseVideoPath", () => {
  it("takes the season from a season folder", () => {
    expect(parseVideoPath("Vinland Saga/Season 2/Vinland Saga S02E03.mkv")).toMatchObject({
      title: "vinland saga",
      season: 2,
      episode: 3,
      folders: ["vinland saga"],
    })
    expect(parseVideoPath("Vinland Saga/Season 2/Episode 04.mkv")).toMatchObject({
      title: "",
      season: 2,
      number: 4,
      folders: ["vinland saga"],
    })
  })

  it("reads a season from a release folder name", () => {
    expect(parseVideoPath("[SubsPlease] Oshi no Ko S2 (1080p)/[SubsPlease] Oshi no Ko - 03 (1080p).mkv")).toMatchObject({
      title: "oshi no ko",
      season: 2,
      number: 3,
      folders: ["oshi no ko"],
    })
  })

  it("treats a Specials folder as season 0 and Extras as extras", () => {
    expect(parseVideoPath("Show/Specials/Show - 01.mkv")).toMatchObject({ season: 0, number: 1 })
    expect(parseVideoPath("Show/Extras/Show - Making of.mkv").extra).toBe(true)
  })

  it("lets the file's own season win over the folder's", () => {
    expect(parseVideoPath("Show/Season 1/Show S02E01.mkv")).toMatchObject({ season: 2, episode: 1 })
  })
})

describe("episodeForFile", () => {
  it("maps absolute numbers through the episode list", () => {
    const aot = seasons(25, 12, 22, 30)
    expect(episodeForFile(parseFileName("Attack on Titan - 75.mkv"), aot)).toEqual({ season: 4, episode: 16 })
    expect(episodeForFile(parseFileName("Attack on Titan - 25.mkv"), aot)).toEqual({ season: 1, episode: 25 })
    expect(episodeForFile(parseFileName("Attack on Titan - 26.mkv"), aot)).toEqual({ season: 2, episode: 1 })
    expect(episodeForFile(parseFileName("Attack on Titan - 999.mkv"), aot)).toBeNull()
  })

  it("ignores specials when counting", () => {
    const list = [{ season: 0, episode: 1 }, ...seasons(3, 3)]
    expect(episodeForFile(parseFileName("Show - 04.mkv"), list)).toEqual({ season: 2, episode: 1 })
  })

  it("reads a season hint's number within the season", () => {
    const list = seasons(25, 12)
    expect(episodeForFile(parseFileName("[Group] Show Name 2nd Season - 03.mkv"), list)).toEqual({
      season: 2,
      episode: 3,
    })
    // Some groups keep counting from season 1.
    expect(episodeForFile(parseFileName("[Group] Show Name 2nd Season - 26.mkv"), list)).toEqual({
      season: 2,
      episode: 1,
    })
  })

  it("assumes season 1 without a list, and trusts explicit numbers", () => {
    expect(episodeForFile(parseFileName("Frieren - 12.mkv"))).toEqual({ season: 1, episode: 12 })
    expect(episodeForFile(parseFileName("One.Piece.S01E004.mkv"), seasons(3))).toEqual({ season: 1, episode: 4 })
    expect(episodeForFile(parseFileName("Your Name (2016).mkv"))).toBeNull()
  })
})

describe("matching files to the shelf", () => {
  const frieren = show("tt1", "Frieren: Beyond Journey's End")
  const vinland = show("tt2", "Vinland Saga")
  const aot = show("tt3", "Attack on Titan", { aliases: ["Shingeki no Kyojin"] })
  const yourName = show("tt4", "Your Name.", { kind: "movie", year: "2016" })
  const aotMovie = show("tt5", "Attack on Titan: The Last Attack", { kind: "movie", year: "2024" })
  const shelf = [aotMovie, frieren, vinland, aot, yourName]

  it("uses full names, the part before a colon, and aliases", () => {
    expect([...showNameKeys(frieren).keys()]).toContain("frieren")
    expect(showNameKeys(frieren).get("frierenbeyondjourneysend")).toBe(2)
    expect([...showNameKeys(aot).keys()]).toContain("shingekinokyojin")
  })

  it("matches by file name, then by folder, and keeps extras and strangers out", () => {
    const list = files(
      "[SubsPlease] Frieren - 12 (1080p) [ABCD1234].mkv",
      "[SubsPlease] Frieren - NCOP (1080p).mkv",
      "Vinland Saga/Season 2/Vinland Saga S02E03.mkv",
      "Vinland Saga/Season 2/Episode 04.mkv",
      "Anime/Shingeki no Kyojin - 75.mkv",
      "Movies/Your Name (2016).mkv",
      "Movies/Your Name (2017).mkv",
      "Unknown Show - 01.mkv",
    )
    const assigned = assignFiles(list, shelf)
    expect(assigned.get("tt1")?.map((m) => m.file.rel)).toEqual([
      "[SubsPlease] Frieren - 12 (1080p) [ABCD1234].mkv",
    ])
    expect(assigned.get("tt2")).toHaveLength(2)
    expect(assigned.get("tt3")?.map((m) => m.parsed.number)).toEqual([75])
    expect(assigned.get("tt4")?.map((m) => m.file.rel)).toEqual(["Movies/Your Name (2016).mkv"])
    expect(assigned.has("tt5")).toBe(false)
  })

  it("counts the added folder's own name, for a folder that holds one show", () => {
    const assigned = assignFiles(files("Episode 01.mkv", "Season 2/Episode 03.mkv"), shelf, "Vinland Saga")
    expect(assigned.get("tt2")?.map((m) => [m.parsed.season, m.parsed.number])).toEqual([
      [undefined, 1],
      [2, 3],
    ])
  })

  it("gives numbered files to the series even when a film shares the short name", () => {
    const assigned = assignFiles(files("Attack on Titan - 01.mkv"), shelf)
    expect(assigned.get("tt3")).toHaveLength(1)
    expect(assigned.get("tt5")).toBeUndefined()
  })

  it("finds the files for one episode, loading the episode list only when needed", async () => {
    const assigned = assignFiles(
      files("AoT/Attack on Titan - 75.mkv", "AoT/Attack on Titan - 03.mkv", "AoT/Attack on Titan S04E16 alt.mkv"),
      shelf,
    )
    const matched = assigned.get("tt3")!
    let loads = 0
    const load = async () => {
      loads++
      return seasons(25, 12, 22, 30)
    }
    const s1 = await filesForEpisode(aot, matched, 1, 3, load)
    expect(s1.map((m) => m.file.rel)).toEqual(["AoT/Attack on Titan - 03.mkv"])
    expect(loads).toBe(0)
    const s4 = await filesForEpisode(aot, matched, 4, 16, load)
    expect(s4.map((m) => m.file.rel).sort()).toEqual([
      "AoT/Attack on Titan - 75.mkv",
      "AoT/Attack on Titan S04E16 alt.mkv",
    ])
    expect(loads).toBe(1)
  })

  it("lists the episodes a show has as files", () => {
    const assigned = assignFiles(
      files("Frieren - 01.mkv", "Frieren - 02.mkv", "Frieren - 02 [alt].mkv", "Movies/Your Name (2016).mkv"),
      shelf,
    )
    expect([...localEpisodeKeys(frieren, assigned.get("tt1")!)]).toEqual(["1:1", "1:2"])
    expect([...localEpisodeKeys(yourName, assigned.get("tt4")!)]).toEqual(["1:1"])
  })
})

describe("folders on disk", () => {
  let base: string
  let lib: string
  let outside: string

  const touch = (file: string, bytes = 10) => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, Buffer.alloc(bytes))
  }

  beforeAll(() => {
    base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "ns-lib-")))
    lib = path.join(base, "Anime")
    outside = path.join(base, "Private")
    touch(path.join(lib, "Frieren", "[SubsPlease] Frieren - 01 (1080p).mkv"))
    touch(path.join(lib, "Frieren", "[SubsPlease] Frieren - 02 (1080p).mkv"))
    touch(path.join(lib, "Frieren", "notes.txt"))
    touch(path.join(lib, "Frieren", ".hidden.mkv"))
    touch(path.join(lib, "Movies", "Your Name (2016).MP4"))
    touch(path.join(outside, "Secret - 01.mkv"))
    // Deep: Anime/1/2/3/4/5/6/7/deep.mkv is 7 folders down.
    touch(path.join(lib, "1", "2", "3", "4", "5", "6", "ok.mkv"))
    touch(path.join(lib, "1", "2", "3", "4", "5", "6", "7", "deep.mkv"))
    if (process.platform !== "win32") {
      fs.symlinkSync(outside, path.join(lib, "escape"))
      fs.symlinkSync(path.join(outside, "Secret - 01.mkv"), path.join(lib, "secret.mkv"))
      fs.symlinkSync(path.join(lib, "Movies"), path.join(lib, "Films"))
      fs.symlinkSync(lib, path.join(lib, "loop"))
    }
  })

  afterAll(() => {
    fs.rmSync(base, { recursive: true, force: true })
  })

  beforeEach(() => clearFolderCache())

  it("validates a folder before it is added", async () => {
    expect(await validateFolderPath(lib)).toEqual({ ok: true, path: lib })
    expect(await validateFolderPath("Anime")).toMatchObject({ ok: false, error: expect.stringMatching(/full path/) })
    expect(await validateFolderPath(path.join(base, "nope"))).toMatchObject({ ok: false, error: expect.stringMatching(/doesn't exist/) })
    expect(await validateFolderPath(path.join(lib, "Frieren", "notes.txt"))).toMatchObject({ ok: false, error: expect.stringMatching(/file/) })
    expect(await validateFolderPath(path.parse(base).root)).toMatchObject({ ok: false, error: expect.stringMatching(/whole drive/) })
    expect(await validateFolderPath(`${lib}\nx`)).toMatchObject({ ok: false })
    expect(await validateFolderPath(42)).toMatchObject({ ok: false })
  })

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("refuses a folder it can't read", async () => {
    const locked = path.join(base, "Locked")
    fs.mkdirSync(locked)
    fs.chmodSync(locked, 0o000)
    try {
      expect(await validateFolderPath(locked)).toMatchObject({ ok: false, error: expect.stringMatching(/can't read/) })
    } finally {
      fs.chmodSync(locked, 0o755)
    }
  })

  it("finds videos only, skips hidden files and caps the depth", async () => {
    const scan = await scanFolder(lib)
    const rels = scan.files.map((f) => f.rel.split(path.sep).join("/"))
    expect(rels).toContain("Frieren/[SubsPlease] Frieren - 01 (1080p).mkv")
    // Once, through "Movies" or its in-folder link "Films".
    expect(rels.filter((r) => r.endsWith("/Your Name (2016).MP4"))).toHaveLength(1)
    expect(rels).toContain("1/2/3/4/5/6/ok.mkv")
    expect(rels).not.toContain("1/2/3/4/5/6/7/deep.mkv")
    expect(rels.some((r) => r.endsWith(".txt") || r.includes(".hidden"))).toBe(false)
    expect(scan.truncated).toBe(true)
    for (const file of scan.files) expect(isInside(lib, file.path)).toBe(true)
  })

  it.skipIf(process.platform === "win32")("never follows a symlink out of the folder", async () => {
    const scan = await scanFolder(lib)
    const rels = scan.files.map((f) => f.rel)
    expect(rels.some((r) => r.includes("Secret") || r.startsWith("escape") || r === "secret.mkv")).toBe(false)
    expect(scan.files.some((f) => f.path.startsWith(outside))).toBe(false)
    // A link inside the folder is fine, and a loop back to the root isn't walked twice.
    const movies = scan.files.filter((f) => f.path.endsWith("Your Name (2016).MP4"))
    expect(movies).toHaveLength(1)
    expect(movies[0]!.path).toBe(path.join(lib, "Movies", "Your Name (2016).MP4"))
    expect(rels.some((r) => r.startsWith("loop"))).toBe(false)
  })

  it("stops at the file cap", async () => {
    const scan = await scanFolder(lib, { maxFiles: 2 })
    expect(scan.files).toHaveLength(2)
    expect(scan.truncated).toBe(true)
  })

  it("reports a folder that has gone instead of throwing", async () => {
    const scan = await scanFolder(path.join(base, "gone"))
    expect(scan).toMatchObject({ files: [], error: expect.any(String) })
  })

  it("caches scans and picks up new files when the folder changes", async () => {
    const first = await getFolderScan(lib)
    expect(await getFolderScan(lib)).toBe(first)
    touch(path.join(lib, "Frieren - 03.mkv"))
    // The root's mtime changed: a rescan runs and is awaited (no wait limit).
    const second = await getFolderScan(lib)
    expect(second).not.toBe(first)
    expect(second!.files.some((f) => f.rel === "Frieren - 03.mkv")).toBe(true)
    fs.rmSync(path.join(lib, "Frieren - 03.mkv"))
  })

  it("doesn't wait for a first scan past waitMs", async () => {
    expect(await getFolderScan(lib, { waitMs: 0 })).toBeNull()
    expect(await getFolderScan(lib)).not.toBeNull()
  })

  it("summarizes a folder for the panel", async () => {
    const [summary] = await summarizeFolders(
      [lib],
      [show("tt1", "Frieren"), show("tt4", "Your Name.", { kind: "movie", year: "2016" })],
    )
    expect(summary).toMatchObject({ path: lib, matched: expect.any(Number), scanning: false })
    expect(summary!.shows.find((s) => s.id === "tt1")?.files).toBe(2)
    expect(summary!.shows.find((s) => s.id === "tt4")?.files).toBeGreaterThanOrEqual(1)
    expect(summary!.videos).toBeGreaterThanOrEqual(4)
  })

  it("only lets mpv open existing video files by absolute path", () => {
    const ep = path.join(lib, "Frieren", "[SubsPlease] Frieren - 01 (1080p).mkv")
    expect(isPlayableLocalFile(ep)).toBe(true)
    expect(isPlayableLocalFile(path.join(lib, "Frieren", "notes.txt"))).toBe(false)
    expect(isPlayableLocalFile(path.join(lib, "Frieren", "missing.mkv"))).toBe(false)
    expect(isPlayableLocalFile("Frieren/x.mkv")).toBe(false)
    expect(isPlayableLocalFile("--script=/tmp/x.lua")).toBe(false)
    expect(isPlayableLocalFile("https://example.com/v.mkv")).toBe(false)
    expect(isPlayableLocalFile(path.join(lib, "Frieren"))).toBe(false)
  })
})
