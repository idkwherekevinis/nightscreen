import { readFileSync } from "fs"
import path from "path"
import { describe, expect, it } from "vitest"
import { exportShelf, mergeShelf, parseShelf, parseShow } from "@/lib/shelf-file"

const defaultShelf = JSON.parse(
  readFileSync(path.join(process.cwd(), "data", "default-shelf.json"), "utf8"),
)

describe("shelf files", () => {
  it("reads the bundled default shelf unchanged", () => {
    const parsed = parseShelf(defaultShelf)!
    expect(parsed.skipped).toBe(0)
    expect(parsed.shows).toEqual(defaultShelf.shows)
  })

  it("round-trips an export", () => {
    const file = exportShelf({ shows: defaultShelf.shows })
    expect(file.format).toBe("nightscreen-shelf")
    expect(parseShelf(JSON.parse(JSON.stringify(file)))!.shows).toEqual(defaultShelf.shows)
  })

  it("fills in sensible values and drops unsafe ones", () => {
    const show = parseShow({
      imdbId: "tt123",
      name: "  Show  ",
      poster: "javascript:alert(1)",
      weight: 999,
      runtimeMinutes: "long",
      extra: "x",
    })!
    expect(show).toMatchObject({
      id: "tt123",
      name: "Show",
      weight: 10,
      runtimeMinutes: 24,
      enabled: true,
    })
    expect(show.poster).toBeUndefined()
    expect(show).not.toHaveProperty("extra")
  })

  it("skips bad and duplicate entries", () => {
    const parsed = parseShelf({
      shows: [
        { imdbId: "tt1", name: "A" },
        { imdbId: "tt1", name: "A again" },
        { imdbId: "../etc", name: "B" },
        { name: "No id" },
        "junk",
      ],
    })!
    expect(parsed.shows.map((s) => s.name)).toEqual(["A"])
    expect(parsed.skipped).toBe(4)
  })

  it("rejects something that isn't a shelf", () => {
    expect(parseShelf("hello")).toBeNull()
    expect(parseShelf({ nope: 1 })).toBeNull()
  })

  it("merging keeps existing shows and adds only new ones", () => {
    const a = parseShow({ imdbId: "tt1", name: "A", weight: 3 })!
    const b = parseShow({ imdbId: "tt2", name: "B" })!
    const { shows, added } = mergeShelf([a], [parseShow({ imdbId: "tt1", name: "A2" })!, b])
    expect(added).toBe(1)
    expect(shows.map((s) => s.name)).toEqual(["A", "B"])
    expect(shows[0]!.weight).toBe(3)
  })
})

describe("per-show settings in a shelf file", () => {
  it("travel with the show, and bad ones are dropped", () => {
    const show = parseShow({
      imdbId: "tt0000001",
      name: "A",
      seasons: [2, 1],
      order: "inOrder",
      bingeCount: 99,
      excludedEpisodes: ["tt0000001:1:1"],
    })
    expect(show).toMatchObject({ seasons: [1, 2], order: "inOrder", excludedEpisodes: ["tt0000001:1:1"] })
    expect(show).not.toHaveProperty("bingeCount")
  })

  it("leaves a show without settings exactly as before", () => {
    const show = parseShow({ imdbId: "tt0000001", name: "A" })!
    expect(Object.keys(show).sort()).toEqual(
      ["addedAt", "enabled", "episodeCount", "id", "imdbId", "name", "runtimeMinutes", "weight"].sort(),
    )
  })
})

describe("channels in a shelf file", () => {
  it("a file without channels (the default shelf too) reads as none", () => {
    expect(parseShelf(defaultShelf)!.channels).toEqual([])
    expect(exportShelf({ shows: defaultShelf.shows })).not.toHaveProperty("channels")
  })

  it("round-trip with their overrides", () => {
    const channels = [{ id: "ch-a", name: "Comfy", showIds: [defaultShelf.shows[0].imdbId], skipSpecials: false }]
    const file = JSON.parse(JSON.stringify(exportShelf({ shows: defaultShelf.shows, channels })))
    expect(parseShelf(file)!.channels).toEqual(channels)
  })
})
