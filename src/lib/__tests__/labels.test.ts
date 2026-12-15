import { describe, expect, it } from "vitest"
import { episodeCode, nextLabel, playLabel } from "@/lib/labels"

describe("playLabel", () => {
  it("shows an episode as SxEy", () => {
    expect(playLabel({ kind: "series" }, { season: 2, episode: 5 })).toBe("S2E5")
    expect(playLabel({}, { season: 1, episode: 1 })).toBe("S1E1")
  })

  it("shows a film as a film, with its year when known", () => {
    const ep = { season: 1, episode: 1 }
    expect(playLabel({ kind: "movie", year: "1999" }, ep)).toBe("Film · 1999")
    expect(playLabel({ kind: "movie", year: "2010–2012" }, ep)).toBe("Film · 2010")
    expect(playLabel({ kind: "movie" }, ep)).toBe("Film")
  })
})

describe("nextLabel", () => {
  it("says Up next for a film and Next episode for a show", () => {
    expect(nextLabel({ kind: "movie", year: "1999" })).toBe("Up next")
    expect(nextLabel({ kind: "movie" })).toBe("Up next")
    expect(nextLabel({ kind: "series" })).toBe("Next episode")
    expect(nextLabel({})).toBe("Next episode")
    expect(nextLabel(undefined)).toBe("Next episode")
  })
})

describe("episodeCode", () => {
  it("drops the season when it isn't known", () => {
    expect(episodeCode(3, 7)).toBe("S3E7")
    expect(episodeCode(undefined, 7)).toBe("E7")
  })
})
