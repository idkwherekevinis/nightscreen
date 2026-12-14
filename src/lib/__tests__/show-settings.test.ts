import { describe, expect, it } from "vitest"
import {
  MAX_EXCLUDED,
  applySettingsPatch,
  effectiveBinge,
  effectiveOrder,
  excludeEpisode,
  formatSeasons,
  importSettings,
  parseSeasonText,
  playableEpisodes,
  validateSettingsPatch,
} from "@/lib/show-settings"
import type { AllowlistedShow, Episode } from "@/lib/types"

const episodes: Episode[] = [1, 2, 3].flatMap((season) =>
  [1, 2].map((n) => ({ id: `tt1:${season}:${n}`, season, episode: n, name: `S${season}E${n}` })),
)

describe("effective settings", () => {
  it("follow Behavior unless the show has its own", () => {
    expect(effectiveOrder({}, { mode: "random-episode" })).toBe("random")
    expect(effectiveOrder({}, { mode: "continue-then-hop" })).toBe("inOrder")
    expect(effectiveOrder({ order: "inOrder" }, { mode: "random-episode" })).toBe("inOrder")
    expect(effectiveBinge({}, { bingeCount: 3 })).toBe(3)
    expect(effectiveBinge({ bingeCount: 1 }, { bingeCount: 3 })).toBe(1)
    expect(effectiveBinge(undefined, { bingeCount: 5 })).toBe(5)
  })
})

describe("playableEpisodes", () => {
  it("keeps everything with no settings", () => {
    expect(playableEpisodes({}, episodes)).toHaveLength(6)
  })

  it("keeps a season range", () => {
    const ids = playableEpisodes({ fromSeason: 2, toSeason: 3 }, episodes).map((e) => e.season)
    expect(ids).toEqual([2, 2, 3, 3])
    expect(playableEpisodes({ fromSeason: 3 }, episodes)).toHaveLength(2)
  })

  it("keeps a list of seasons, which wins over a range", () => {
    const kept = playableEpisodes({ seasons: [1, 3], fromSeason: 2, toSeason: 2 }, episodes)
    expect(kept.map((e) => e.season)).toEqual([1, 1, 3, 3])
  })

  it("leaves out excluded episodes", () => {
    const kept = playableEpisodes({ excludedEpisodes: ["tt1:1:1", "tt1:3:2"] }, episodes)
    expect(kept.map((e) => e.id)).not.toContain("tt1:1:1")
    expect(kept).toHaveLength(4)
  })

  it("ignores seasons for a film", () => {
    const film = [{ id: "tt9:1:1", season: 1, episode: 1, name: "Film" }]
    expect(playableEpisodes({ kind: "movie", fromSeason: 4 }, film)).toHaveLength(1)
  })
})

describe("parseSeasonText", () => {
  it("reads all, one season, a range, an open range and a list", () => {
    expect(parseSeasonText("")).toEqual({ seasons: null, fromSeason: null, toSeason: null })
    expect(parseSeasonText(" All ")).toEqual({ seasons: null, fromSeason: null, toSeason: null })
    expect(parseSeasonText("2")).toEqual({ seasons: null, fromSeason: 2, toSeason: 2 })
    expect(parseSeasonText("1 - 3")).toEqual({ seasons: null, fromSeason: 1, toSeason: 3 })
    expect(parseSeasonText("3+")).toEqual({ seasons: null, fromSeason: 3, toSeason: null })
    expect(parseSeasonText("5, 1,3,3")).toEqual({ seasons: [1, 3, 5], fromSeason: null, toSeason: null })
  })

  it("shows a filter with only a last season as 'up to', since season 0 plays too", () => {
    expect(formatSeasons({ toSeason: 3 })).toBe("up to 3")
    expect(parseSeasonText("Up to 3")).toEqual({ seasons: null, fromSeason: null, toSeason: 3 })
    expect(parseSeasonText("-3")).toEqual({ seasons: null, fromSeason: null, toSeason: 3 })
    expect(parseSeasonText("up to x")).toHaveProperty("error")
  })

  it("says what's wrong with bad input", () => {
    expect(parseSeasonText("3-1")).toHaveProperty("error")
    expect(parseSeasonText("one")).toHaveProperty("error")
    expect(parseSeasonText("1,x")).toHaveProperty("error")
    expect(parseSeasonText("9999")).toHaveProperty("error")
  })

  it("round-trips with formatSeasons", () => {
    for (const text of ["", "2", "1-3", "3+", "up to 3", "1, 3, 5"]) {
      const patch = parseSeasonText(text)
      if ("error" in patch) throw new Error(patch.error)
      const show: Partial<AllowlistedShow> = {}
      applySettingsPatch(show, patch)
      expect(formatSeasons(show)).toBe(text)
    }
  })
})

describe("validateSettingsPatch", () => {
  it("accepts good values and null to clear", () => {
    expect(
      validateSettingsPatch({
        seasons: [3, 1, 1],
        order: "inOrder",
        bingeCount: 2,
        excludedEpisodes: ["tt1:1:1"],
      }),
    ).toEqual({ seasons: [1, 3], order: "inOrder", bingeCount: 2, excludedEpisodes: ["tt1:1:1"] })
    expect(validateSettingsPatch({ order: null, bingeCount: null, fromSeason: null })).toEqual({
      order: null,
      bingeCount: null,
      fromSeason: null,
    })
  })

  it("ignores keys it doesn't know", () => {
    expect(validateSettingsPatch({ enabled: false, weight: 3 })).toEqual({})
  })

  it.each([
    [{ seasons: "1-3" }],
    [{ seasons: [1.5] }],
    [{ fromSeason: -1 }],
    [{ toSeason: "2" }],
    [{ order: "shuffle" }],
    [{ bingeCount: 0 }],
    [{ bingeCount: 13 }],
    [{ bingeCount: 2.5 }],
    [{ excludedEpisodes: "tt1:1:1" }],
    [{ excludedEpisodes: ["<script>"] }],
    [{ excludedEpisodes: Array.from({ length: MAX_EXCLUDED + 1 }, (_, i) => `tt1:1:${i}`) }],
  ])("refuses %j", (body) => {
    expect(validateSettingsPatch(body)).toHaveProperty("error")
  })
})

describe("applySettingsPatch", () => {
  it("swaps a list for a range and back", () => {
    const show: Partial<AllowlistedShow> = { seasons: [1, 2] }
    applySettingsPatch(show, { fromSeason: 2, toSeason: 4 })
    expect(show).toEqual({ fromSeason: 2, toSeason: 4 })
    applySettingsPatch(show, { seasons: [5] })
    expect(show).toEqual({ seasons: [5] })
  })

  it("refuses a range that runs backwards", () => {
    const show: Partial<AllowlistedShow> = { toSeason: 2 }
    expect(applySettingsPatch(show, { fromSeason: 3 })).toHaveProperty("error")
  })

  it("removes cleared settings so the show inherits again", () => {
    const show: Partial<AllowlistedShow> = { order: "random", bingeCount: 4, excludedEpisodes: ["x"] }
    applySettingsPatch(show, { order: null, bingeCount: null, excludedEpisodes: [] })
    expect(show).toEqual({})
  })
})

describe("excludeEpisode", () => {
  it("adds once and keeps the newest", () => {
    const show: Partial<AllowlistedShow> = {}
    excludeEpisode(show, "a")
    excludeEpisode(show, "a")
    expect(show.excludedEpisodes).toEqual(["a"])
    for (let i = 0; i < MAX_EXCLUDED + 5; i++) excludeEpisode(show, `e${i}`)
    expect(show.excludedEpisodes).toHaveLength(MAX_EXCLUDED)
    expect(show.excludedEpisodes!.at(-1)).toBe(`e${MAX_EXCLUDED + 4}`)
  })
})

describe("importSettings", () => {
  it("keeps good settings from a shelf file and drops bad ones", () => {
    expect(
      importSettings({ seasons: [2], order: "nope", bingeCount: 2, fromSeason: 5, toSeason: 1 }),
    ).toEqual({ seasons: [2], bingeCount: 2 })
    expect(importSettings({ fromSeason: 5, toSeason: 1, order: "inOrder" })).toEqual({ order: "inOrder" })
  })
})
