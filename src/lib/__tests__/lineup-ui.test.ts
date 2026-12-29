import { describe, expect, it } from "vitest"
import type { Lineup, LineupEntry, UpcomingEvent } from "@/lib/lineup-contract"
import {
  groupUpcoming,
  insertLineup,
  relativeDay,
  removeLineup,
  reorderLineup,
  swapLineup,
  upcomingSentence,
} from "@/lib/lineup-ui"

function entry(id: string, showId: string, status: LineupEntry["status"] = "queued"): LineupEntry {
  return {
    id,
    showId,
    episodeIds: [`${showId}:1`],
    kind: "series",
    season: 1,
    startEpisode: 1,
    endEpisode: 3,
    durationMinutes: 66,
    source: "generated",
    status,
    startsAt: "2026-12-29T19:00:00.000Z",
    endsAt: "2026-12-29T20:06:00.000Z",
    episodeNumbers: [1, 2, 3],
  }
}

const lineup: Lineup = {
  channelId: "late",
  revision: 4,
  updatedAt: "2026-12-29T19:00:00.000Z",
  entries: [entry("a", "one", "playing"), entry("b", "two"), entry("c", "three"), entry("d", "four")],
  reserve: [entry("r", "reserve")],
}

describe("lineup PUT entries", () => {
  it("reorders queued rows and keeps the playing row first, then reserve", () => {
    const body = reorderLineup(lineup, 3, 1)
    expect(body.revision).toBe(4)
    expect(body.channelId).toBe("late")
    expect(body.entries.map((row) => ("id" in row ? row.id : row.showId))).toEqual(["a", "d", "b", "c", "r"])
    expect(body.entries[0]).not.toHaveProperty("startsAt")
  })

  it("inserts a new show as showId and source", () => {
    const body = insertLineup(lineup, 2, "death", "channel", false, false)
    expect(body.entries[2]).toEqual({ showId: "death", source: "channel" })
    expect(body.entries.map((row) => ("id" in row ? row.id : row.showId))).toEqual(["a", "b", "death", "c", "d", "r"])
  })

  it("inserts at the end, and when the window is full moves the last visible row to reserve", () => {
    const open = insertLineup(lineup, 4, "ghoul", "shelf", false, true)
    expect(open.entries.at(-2)).toEqual({ showId: "ghoul", source: "shelf" })
    const full = insertLineup(lineup, 4, "ghoul", "shelf", true, true)
    expect(full.entries.map((row) => ("id" in row ? row.id : row.showId))).toEqual(["a", "b", "c", "ghoul", "d", "r"])
  })

  it("swaps a queued row for a new batch", () => {
    const body = swapLineup(lineup, "c", "vinland", "channel")
    expect(body.entries[2]).toEqual({ showId: "vinland", source: "channel" })
    expect(body.entries.map((row) => ("id" in row ? row.id : "new"))).toEqual(["a", "b", "new", "d", "r"])
  })

  it("removes a queued row and leaves the playing row", () => {
    const body = removeLineup(lineup, "b")
    expect(body.entries.map((row) => ("id" in row ? row.id : row.showId))).toEqual(["a", "c", "d", "r"])
    expect(removeLineup(lineup, "a").entries[0]).toMatchObject({ id: "a" })
  })
})

const now = new Date(2026, 11, 29, 19, 0, 0)

function event(partial: Partial<UpcomingEvent> & Pick<UpcomingEvent, "title" | "date" | "precision">): UpcomingEvent {
  return {
    showId: partial.showId ?? partial.title,
    imdbId: partial.imdbId ?? "tt",
    season: partial.season ?? 2,
    matchOverridden: false,
    catalogId: "cat",
    ...partial,
  }
}

describe("upcoming grouping and relative dates", () => {
  it("groups day-precision events this month, then later by precision", () => {
    const grouped = groupUpcoming(
      [
        event({ title: "Jujutsu Kaisen", date: "2026-12-31", precision: "day", finale: true, season: 2 }),
        event({ title: "Vinland Saga", date: "2027-01-02", precision: "day", season: 3 }),
        event({ title: "Slime", date: "2027-03", precision: "month", season: 4 }),
        event({ title: "Frieren", date: "2027", precision: "year", season: 2 }),
        event({ title: "Past", date: "2026-12-01", precision: "day" }),
      ],
      now,
    )
    expect(grouped.thisMonth.map((e) => e.title)).toEqual(["Jujutsu Kaisen"])
    expect(grouped.later.map((e) => e.title)).toEqual(["Vinland Saga", "Slime", "Frieren"])
  })

  it("writes today, tomorrow, and in N days, and never invents a day for month or year", () => {
    expect(relativeDay(event({ title: "A", date: "2026-12-29", precision: "day" }), now)).toBe("today")
    expect(relativeDay(event({ title: "A", date: "2026-12-30", precision: "day" }), now)).toBe("tomorrow")
    expect(upcomingSentence(event({ title: "Vinland Saga", date: "2027-01-02", precision: "day", season: 3 }), now)).toBe(
      "Vinland Saga season 3 starts Sat Jan 2 · in 4 days",
    )
    expect(
      upcomingSentence(event({ title: "Jujutsu Kaisen", date: "2026-12-31", precision: "day", finale: true }), now),
    ).toBe("Jujutsu Kaisen season finale Thu Dec 31 · in 2 days")
    expect(upcomingSentence(event({ title: "Slime", date: "2027-03", precision: "month", season: 4 }), now)).toBe(
      "Slime season 4 starts March 2027",
    )
    expect(upcomingSentence(event({ title: "Frieren", date: "2027", precision: "year", season: 2 }), now)).toBe(
      "Frieren season 2 is coming in 2027",
    )
  })
})
