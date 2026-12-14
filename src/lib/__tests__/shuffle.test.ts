import { describe, expect, it } from "vitest"
import {
  NEVER_PLAYED_WEIGHT,
  PLAY_HISTORY_LIMIT,
  episodeWeight,
  forClient,
  pickFreshEpisode,
  pruneHistory,
  recordPlay,
  unrecordPlay,
} from "@/lib/shuffle"
import type { AllowlistedShow, Episode, PlayHistory } from "@/lib/types"

const DAY = 24 * 60 * 60_000
const NOW = Date.parse("2026-12-14T12:00:00Z")

function eps(n: number): Episode[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `tt1:1:${i + 1}`,
    season: 1,
    episode: i + 1,
    name: `Ep ${i + 1}`,
  }))
}

/** A random() that returns the given values in turn. */
function rolls(...values: number[]) {
  let i = 0
  return () => values[i++ % values.length]!
}

describe("episodeWeight", () => {
  it("gives never-played episodes the most weight", () => {
    expect(episodeWeight(undefined, NOW)).toBe(NEVER_PLAYED_WEIGHT)
    expect(episodeWeight(NOW - 400 * DAY, NOW)).toBeLessThan(NEVER_PLAYED_WEIGHT)
  })

  it("grows with time since the last play", () => {
    const hour = episodeWeight(NOW - 60 * 60_000, NOW)
    const week = episodeWeight(NOW - 7 * DAY, NOW)
    const month = episodeWeight(NOW - 30 * DAY, NOW)
    expect(hour).toBeLessThan(week)
    expect(week).toBeLessThan(month)
  })
})

describe("pickFreshEpisode", () => {
  it("prefers an episode that never played", () => {
    const list = eps(3)
    const history = { "tt1:1:1": NOW - 2 * DAY, "tt1:1:2": NOW - 3 * DAY }
    // A roll in the middle of the range lands on the never-played episode,
    // which holds almost all of the weight.
    const pick = pickFreshEpisode(list, history, { now: NOW, random: rolls(0.5) })
    expect(pick?.id).toBe("tt1:1:3")
  })

  it("leaves out the show's most recent picks while others remain", () => {
    const list = eps(6)
    // Played newest first: 6, 5, 4 (the 3 most recent are blocked for 6 episodes).
    const history = {
      "tt1:1:6": NOW - 1_000,
      "tt1:1:5": NOW - 2_000,
      "tt1:1:4": NOW - 3_000,
      "tt1:1:3": NOW - 40 * DAY,
      "tt1:1:2": NOW - 41 * DAY,
      "tt1:1:1": NOW - 42 * DAY,
    }
    for (const r of [0, 0.25, 0.5, 0.75, 0.999]) {
      const pick = pickFreshEpisode(list, history, { now: NOW, random: rolls(r) })
      expect(["tt1:1:1", "tt1:1:2", "tt1:1:3"]).toContain(pick?.id)
    }
  })

  it("never picks the episode that was just on while there's another", () => {
    const list = eps(2)
    for (const r of [0, 0.5, 0.999]) {
      const pick = pickFreshEpisode(list, {}, { avoidId: "tt1:1:1", now: NOW, random: rolls(r) })
      expect(pick?.id).toBe("tt1:1:2")
    }
  })

  it("still plays a one-episode show", () => {
    const list = eps(1)
    expect(pickFreshEpisode(list, { "tt1:1:1": NOW }, { avoidId: "tt1:1:1", now: NOW })?.id).toBe("tt1:1:1")
    expect(pickFreshEpisode([], {}, { now: NOW })).toBeNull()
  })

  it("works through a short show before repeating one", () => {
    const list = eps(4)
    const history: Record<string, number> = {}
    const seen: string[] = []
    let now = NOW
    let last: string | undefined
    for (let i = 0; i < 4; i++) {
      const pick = pickFreshEpisode(list, history, { avoidId: last, now, random: rolls(0.37) })!
      seen.push(pick.id)
      history[pick.id] = now
      last = pick.id
      now += 30 * 60_000
    }
    expect(new Set(seen).size).toBe(4)
  })
})

describe("recordPlay and unrecordPlay", () => {
  it("records when an episode played and returns the time before", () => {
    const store: { history?: PlayHistory } = {}
    expect(recordPlay(store, "a", "tt1:1:1", 1000)).toBeNull()
    expect(recordPlay(store, "a", "tt1:1:1", 2000)).toBe(1000)
    expect(store.history).toEqual({ a: { "tt1:1:1": 2000 } })
  })

  it("puts back the time before, or forgets a first play", () => {
    const store: { history?: PlayHistory } = { history: { a: { "tt1:1:1": 1000 } } }
    const before = recordPlay(store, "a", "tt1:1:1", 5000)
    unrecordPlay(store, "a", "tt1:1:1", before)
    expect(store.history!.a!["tt1:1:1"]).toBe(1000)

    const first = recordPlay(store, "a", "tt1:1:2", 6000)
    unrecordPlay(store, "a", "tt1:1:2", first)
    expect(store.history!.a).not.toHaveProperty("tt1:1:2")
  })

  it("keeps only the newest entries per show", () => {
    const store: { history?: PlayHistory } = {}
    for (let i = 0; i < PLAY_HISTORY_LIMIT + 25; i++) recordPlay(store, "a", `tt1:1:${i}`, i)
    const kept = store.history!.a!
    expect(Object.keys(kept)).toHaveLength(PLAY_HISTORY_LIMIT)
    expect(kept).not.toHaveProperty("tt1:1:0")
    expect(kept).toHaveProperty(`tt1:1:${PLAY_HISTORY_LIMIT + 24}`)
  })
})

describe("pruneHistory and forClient", () => {
  it("forgets shows that left the shelf", () => {
    const store = {
      shows: [{ id: "a" } as AllowlistedShow],
      history: { a: { x: 1 }, gone: { y: 2 } },
    }
    pruneHistory(store)
    expect(store.history).toEqual({ a: { x: 1 } })
  })

  it("leaves the history out of what the panel gets", () => {
    const sent = forClient({ shows: [], history: { a: { x: 1 } } })
    expect(sent).toEqual({ shows: [] })
    expect(forClient({ shows: [] })).toEqual({ shows: [] })
  })
})
