import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { GET, PUT } from "@/app/api/lineup/route"
import { ensureLineup } from "@/lib/lineup"
import { clearEpisodeCache } from "@/lib/orchestrator"
import type { Lineup } from "@/lib/lineup-contract"
import { DEFAULT_STORE, type AllowlistedShow, type AppStore, type Episode } from "@/lib/types"

let store: AppStore
let offline = false
vi.mock("@/lib/store", () => ({
  readStore: async () => structuredClone(store),
  updateStore: async (mutate: (s: AppStore) => void) => {
    const next = structuredClone(store)
    mutate(next)
    store = next
    return structuredClone(store)
  },
}))

vi.mock("@/lib/cinemeta", () => ({
  getSeriesMeta: async (id: string) => {
    if (offline) throw new Error("offline")
    return { id }
  },
  episodesFromMeta: ({ id }: { id: string }): Episode[] =>
    Array.from({ length: 30 }, (_, i) => ({
      id: `${id}:1:${i + 1}`, season: 1, episode: i + 1, name: `Episode ${i + 1}`,
    })),
}))

function show(id: string, settings: Partial<AllowlistedShow> = {}): AllowlistedShow {
  return {
    id, imdbId: `tt${id}`, enabled: true, name: id, addedAt: "", episodeCount: 30,
    weight: 1, runtimeMinutes: 20, ...settings,
  }
}

const url = "http://127.0.0.1:3847/api/lineup"

function put(body: unknown) {
  return PUT(new Request(url, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }))
}

beforeEach(() => {
  offline = false
  clearEpisodeCache()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime("2026-12-29T19:00:00Z")
  store = structuredClone(DEFAULT_STORE)
  store.shows = [show("111"), show("222"), show("333")]
  store.policy.mode = "continue-then-hop"
})
afterEach(() => { vi.useRealTimers() })

describe("rolling lineup", () => {
  it("applies channel and show overrides, exclusions, runtime fallbacks and per-episode buffers", async () => {
    store.shows = [
      show("111", { bingeCount: 3, excludedEpisodes: ["tt111:1:2"], runtimeMinutes: 0 }),
      show("222"),
      show("333", { kind: "movie" }),
    ]
    store.channels = [{ id: "a", name: "A", showIds: ["tt111", "tt222", "tt333"], bingeCount: 2 }]
    store.policy.advanceBufferMinutes = 1
    const res = await GET(new Request(url + "?channel=a"))
    const lineup: Lineup = await res.json()
    expect(lineup.channelId).toBe("a")
    const [first, second] = lineup.entries
    expect([first, second]).toEqual(expect.arrayContaining([
      expect.objectContaining({ showId: "111", episodeNumbers: [1, 3, 4], durationMinutes: 69 }),
      expect.objectContaining({ showId: "222", episodeNumbers: [1, 2], durationMinutes: 42 }),
    ]))
    expect(lineup.entries.every((e) => e.kind === "series")).toBe(true)
    expect(first.endsAt).toBe(second.startsAt)
    expect(store.lineups?.[0].entries[0]).not.toHaveProperty("startsAt")
    expect(store.progress).toEqual({})
  })

  it("concurrent top-ups agree and never duplicate batches or resize existing ones", async () => {
    const [one, two] = await Promise.all([ensureLineup(null), ensureLineup(null)])
    expect(two).toEqual(one)
    expect(one.entries).toHaveLength(4)
    expect(new Set(one.entries.slice(0, 3).map((e) => e.showId)).size).toBe(3)
    expect(one.entries[3].episodeNumbers).toEqual([4, 5, 6])
    store.policy.bingeCount = 1
    store.policy.lineupHours = 2
    const shorter = await ensureLineup(null)
    expect(shorter.entries).toEqual(one.entries.slice(0, 2))
    expect(shorter.reserve.map((r) => r.id)).toEqual(one.entries.slice(2).map((r) => r.id))
    store.policy.lineupHours = 6
    const longer = await ensureLineup(null)
    expect(longer.entries.slice(0, 4)).toEqual(one.entries)
    expect(longer.entries.slice(4)).toHaveLength(6)
    expect(longer.reserve).toEqual([])
    expect(await ensureLineup(null)).toEqual(longer)
  })

  it("uses the current episode deadline plus later episodes and locks the playing row", async () => {
    const initial = await ensureLineup(null)
    const first = initial.entries[0]
    store.runtime.running = true
    store.runtime.nowPlaying = {
      showId: first.showId, showName: "Live", imdbId: `tt${first.showId}`,
      episodeId: first.episodeIds[1], episodeName: "Episode 2", episode: 2, season: 1,
      startedAt: "2026-12-29T18:42:00Z", resumedFromSec: 60,
      advanceAt: "2026-12-29T19:01:00Z", label: "", deepLink: "",
    }
    const live = await ensureLineup(null)
    expect(live.entries).toHaveLength(5)
    expect(live.entries[0]).toMatchObject({
      id: first.id, status: "playing", startsAt: "2026-12-29T18:21:00.000Z", endsAt: "2026-12-29T19:21:00.000Z",
    })
    expect(live.entries[1].startsAt).toBe(live.entries[0].endsAt)
    expect((await put({ ...live, entries: live.entries.slice(1) })).status).toBe(400)
    expect(await ensureLineup(null)).toEqual(live)
  })

  it("only plans a movie once, even when the channel cannot fill the window", async () => {
    store.shows = [show("111", { kind: "movie" }), show("222", { kind: "movie" })]
    const films = await ensureLineup(null)
    expect(films.entries).toHaveLength(2)
    for (const film of films.entries) {
      expect(film.episodeIds).toEqual([`tt${film.showId}:1:1`])
    }
    expect((await put({ ...films, entries: [...films.entries, { showId: "111", source: "shelf" }] })).status).toBe(400)
  })

  it("keeps the edited queue during a catalog outage and appends on retry", async () => {
    const original = await ensureLineup(null)
    const response = await put({ ...original, entries: [...original.entries].reverse() })
    const edited: Lineup = await response.json()
    store.policy.lineupHours = 6
    clearEpisodeCache()
    offline = true
    expect(await ensureLineup(null)).toEqual(edited)
    expect((await put({ ...edited, entries: [] })).status).not.toBe(200)
    offline = false
    const refilled = await ensureLineup(null)
    expect(refilled.entries.slice(0, 4)).toEqual(edited.entries)
    expect(refilled.entries).toHaveLength(6)
  })
})

describe("PUT /api/lineup", () => {
  it("returns the winner with 409 for a concurrent stale edit", async () => {
    const plan = await ensureLineup(null)
    const responses = await Promise.all([
      put({ ...plan, entries: [...plan.entries].reverse() }),
      put({ ...plan, entries: [...plan.entries.slice(1), plan.entries[0]] }),
    ])
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409])
    const current = await ensureLineup(null)
    expect(await responses.find((r) => r.status === 409)?.json()).toEqual({ error: "revision_conflict", current })
    expect(current.revision).toBe(plan.revision + 1)
  })

  it("keeps shelf-only insertions, restores the reserve, and prunes disabled titles", async () => {
    store.channels = [{ id: "a", name: "A", showIds: ["tt111", "tt222"] }]
    const original = await ensureLineup("a")
    const insert = { showId: "333", source: "shelf" }
    const result = await put({ ...original, entries: [insert, ...original.entries] })
    const edited: Lineup = await result.json()
    expect(edited.entries[0]).toMatchObject(insert)
    expect(edited.reserve[0].id).toBe(original.entries.at(-1)?.id)
    expect(await ensureLineup("a")).toEqual(edited)
    store.shows[2].enabled = false
    expect((await ensureLineup("a")).entries).toEqual(original.entries)
  })

  it("undo restores deleted batches by id without trusting submitted times or durations", async () => {
    const plan = await ensureLineup(null)
    const removed: Lineup = await (await put({ ...plan, entries: plan.entries.slice(1) })).json()
    const undo = await put({
      ...removed,
      entries: plan.entries.map((r) => ({ ...r, durationMinutes: 0, startsAt: "invalid" })),
    })
    expect((await undo.json()).entries).toEqual(plan.entries)
  })

  it("rejects unknown channels, malformed edits, and cross-site writes", async () => {
    expect((await GET(new Request(url + "?channel=missing"))).status).toBe(404)
    expect((await put({ channelId: null, revision: 0, entries: [null] })).status).toBe(400)
    expect((await PUT(new Request(url, { method: "PUT", headers: { origin: "https://example.org" } }))).status).toBe(403)
    expect(store.lineups).toBeUndefined()
  })
})
