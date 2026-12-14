import { describe, expect, it } from "vitest"
import {
  MAX_CHANNELS,
  activeChannel,
  channelPolicy,
  channelView,
  channelsForShow,
  describeChannelOverrides,
  enabledInChannel,
  mergeChannels,
  parseChannels,
  pruneChannels,
} from "@/lib/channels"
import { effectiveBinge, effectiveOrder } from "@/lib/show-settings"
import { DEFAULT_POLICY, DEFAULT_STORE, type AllowlistedShow, type AppStore, type Channel } from "@/lib/types"

function show(id: string, extra: Partial<AllowlistedShow> = {}): AllowlistedShow {
  return {
    id,
    imdbId: id,
    name: id,
    runtimeMinutes: 24,
    enabled: true,
    weight: 1,
    episodeCount: 12,
    addedAt: "2026-01-01T00:00:00.000Z",
    ...extra,
  }
}

function store(channels?: Channel[], activeChannelId?: string | null): AppStore {
  return {
    ...structuredClone(DEFAULT_STORE),
    shows: [show("tt1"), show("tt2", { enabled: false }), show("tt3")],
    ...(channels ? { channels } : {}),
    runtime: { ...structuredClone(DEFAULT_STORE.runtime), activeChannelId },
  }
}

const comfy: Channel = { id: "ch-comfy", name: "Comfy", showIds: ["tt1", "tt2"], bingeCount: 1, order: "inOrder" }

describe("the active channel", () => {
  it("is Everything when none is set, or the one set is gone", () => {
    expect(activeChannel(store())).toBeNull()
    expect(activeChannel(store([comfy], null))).toBeNull()
    expect(activeChannel(store([comfy], "ch-deleted"))).toBeNull()
    expect(activeChannel(store([comfy], "ch-comfy"))).toEqual(comfy)
  })

  it("sees only its shows, with its overrides on Behavior", () => {
    const view = channelView(store([comfy], "ch-comfy"))
    expect(view.shows.map((s) => s.id)).toEqual(["tt1", "tt2"])
    expect(view.policy.bingeCount).toBe(1)
    expect(view.policy.mode).toBe("continue-then-hop")
    expect(view.policy.skipSpecials).toBe(DEFAULT_POLICY.skipSpecials)
    expect(enabledInChannel(view, comfy)).toBe(1)
  })

  it("leaves Everything exactly as the store is", () => {
    const s = store([comfy], null)
    expect(channelView(s)).toBe(s)
    expect(channelPolicy(s.policy, null)).toBe(s.policy)
  })

  it("puts a show's own settings over the channel's, and the channel's over Behavior", () => {
    const policy = channelPolicy({ ...DEFAULT_POLICY, bingeCount: 5, mode: "random-episode" }, comfy)
    expect(effectiveBinge({}, policy)).toBe(1)
    expect(effectiveBinge({ bingeCount: 3 }, policy)).toBe(3)
    expect(effectiveOrder({}, policy)).toBe("inOrder")
    expect(effectiveOrder({ order: "random" }, policy)).toBe("random")
  })

  it("tags a show with the channels it is in", () => {
    const action: Channel = { id: "ch-a", name: "Action", showIds: ["tt3", "tt1"] }
    expect(channelsForShow([comfy, action], show("tt1")).map((c) => c.name)).toEqual(["Comfy", "Action"])
    expect(channelsForShow(undefined, show("tt1"))).toEqual([])
  })

  it("describes its overrides", () => {
    expect(describeChannelOverrides(comfy)).toBe("1 in a row · in order")
    expect(describeChannelOverrides({ ...comfy, bingeCount: undefined, order: undefined, skipSpecials: false })).toBe(
      "with specials",
    )
  })
})

describe("parseChannels", () => {
  it("drops bad entries and overrides, unknown shows, and makes names and ids unique", () => {
    const parsed = parseChannels(
      [
        { id: "ch-1", name: " Comfy ", showIds: ["tt1", "tt9", 4, "tt1"], bingeCount: 99, order: "inOrder" },
        { id: "ch-1", name: "Action", showIds: ["tt3"], skipSpecials: false },
        { name: "comfy" },
        { name: "Everything" },
        { name: 7 },
        "junk",
        null,
      ],
      [show("tt1"), show("tt3")],
    )
    expect(parsed).toHaveLength(2)
    expect(parsed[0]).toEqual({ id: "ch-1", name: "Comfy", showIds: ["tt1"], order: "inOrder" })
    expect(parsed[1]).toMatchObject({ name: "Action", showIds: ["tt3"], skipSpecials: false })
    expect(parsed[1]!.id).not.toBe("ch-1")
  })

  it("keeps at most 20, and reads nothing from a non-list", () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ name: `C${i}` }))
    expect(parseChannels(many)).toHaveLength(MAX_CHANNELS)
    expect(parseChannels({ name: "x" })).toEqual([])
    expect(parseChannels(undefined)).toEqual([])
  })
})

describe("pruneChannels and mergeChannels", () => {
  it("drops shows that left the shelf and goes back to Everything when the channel is gone", () => {
    const s = store([{ ...comfy, showIds: ["tt1", "tt9"] }], "ch-gone")
    pruneChannels(s)
    expect(s.channels![0]!.showIds).toEqual(["tt1"])
    expect(s.runtime.activeChannelId).toBeNull()
  })

  it("adds channels whose names are free, with fresh ids where taken", () => {
    const merged = mergeChannels(
      [comfy],
      [
        { id: "ch-comfy", name: "COMFY", showIds: [] },
        { id: "ch-comfy", name: "Action", showIds: [] },
      ],
    )
    expect(merged.added).toBe(1)
    expect(merged.channels.map((c) => c.name)).toEqual(["Comfy", "Action"])
    expect(merged.channels[1]!.id).not.toBe("ch-comfy")
  })
})
