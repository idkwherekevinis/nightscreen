import { beforeEach, describe, expect, it, vi } from "vitest"
import { DEFAULT_POLICY, DEFAULT_STORE, type AllowlistedShow, type AppStore } from "@/lib/types"

let memStore: AppStore
vi.mock("@/lib/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/store")>()),
  readStore: async () => structuredClone(memStore),
  updateStore: async (mutator: (s: AppStore) => AppStore | void) => {
    const current = structuredClone(memStore)
    memStore = structuredClone(mutator(current) ?? current)
    return structuredClone(memStore)
  },
}))
vi.mock("@/lib/log", () => ({ logEvent: () => undefined }))
const replans: number[] = []
vi.mock("@/lib/orchestrator", () => ({
  replanPicks: () => {
    replans.push(Date.now())
  },
}))

const list = await import("@/app/api/channels/route")
const one = await import("@/app/api/channels/[id]/route")

const HOST = "127.0.0.1:3847"

function request(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  return new Request(`http://${HOST}${path}`, {
    method,
    headers: { "content-type": "application/json", host: HOST, ...headers },
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  })
}

const params = (id: string) => ({ params: Promise.resolve({ id }) })
const create = (body: unknown, headers?: Record<string, string>) =>
  list.POST(request("POST", "/api/channels", body, headers))
const patch = (id: string, body: unknown, headers?: Record<string, string>) =>
  one.PATCH(request("PATCH", `/api/channels/${id}`, body, headers), params(id))
const del = (id: string, headers?: Record<string, string>) =>
  one.DELETE(request("DELETE", `/api/channels/${id}`, undefined, headers), params(id))

function show(imdbId: string, name: string, extra: Partial<AllowlistedShow> = {}): AllowlistedShow {
  return {
    id: imdbId,
    imdbId,
    kind: "series",
    name,
    runtimeMinutes: 24,
    enabled: true,
    weight: 1,
    episodeCount: 12,
    addedAt: "2026-01-01T00:00:00.000Z",
    ...extra,
  }
}

beforeEach(() => {
  replans.length = 0
  memStore = structuredClone({
    ...DEFAULT_STORE,
    policy: { ...DEFAULT_POLICY },
    shows: [show("tt0000001", "First"), show("tt0000002", "Second"), show("tt0000003", "Third", { id: "kitsu:3" })],
    history: { tt0000001: { "tt0000001:1:1": 1 } },
  })
})

describe("POST /api/channels", () => {
  it("makes a channel and answers with the client store", async () => {
    const res = await create({ name: "  Comfy   nights ", showIds: ["tt0000001", "kitsu:3", "tt0000001"], bingeCount: 2 })
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data).not.toHaveProperty("history")
    expect(data.channel).toMatchObject({ name: "Comfy nights", showIds: ["tt0000001", "tt0000003"], bingeCount: 2 })
    expect(data.channel.id).toMatch(/^ch-/)
    expect(memStore.channels).toEqual([data.channel])
    expect(data.channels).toEqual([data.channel])
  })

  it("lists channels and the active one", async () => {
    await create({ name: "Action" })
    const res = await list.GET()
    const data = await res.json()
    expect(data.channels).toHaveLength(1)
    expect(data.activeChannelId).toBeNull()
  })

  it("checks the name, the shows and the overrides", async () => {
    const bad = [
      {},
      { name: "" },
      { name: "x".repeat(41) },
      { name: "everything" },
      { name: "Bad\u0007" },
      { name: "A", showIds: ["tt9999999"] },
      { name: "A", showIds: "tt0000001" },
      { name: "A", bingeCount: 0 },
      { name: "A", bingeCount: 13 },
      { name: "A", order: "shuffle" },
      { name: "A", skipSpecials: "yes" },
    ]
    for (const body of bad) {
      const res = await create(body)
      expect(res.status, JSON.stringify(body)).toBe(400)
    }
    expect(memStore.channels).toBeUndefined()
  })

  it("refuses a second channel with the same name, case ignored", async () => {
    await create({ name: "Comfy" })
    const res = await create({ name: "COMFY" })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/already/)
  })

  it("stops at 20 channels", async () => {
    for (let i = 0; i < 20; i++) expect((await create({ name: `C${i}` })).status).toBe(200)
    const res = await create({ name: "One more" })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/20/)
    expect(memStore.channels).toHaveLength(20)
  })

  it("refuses cross-site requests, non-JSON and oversized bodies", async () => {
    expect((await create({ name: "A" }, { "sec-fetch-site": "cross-site" })).status).toBe(403)
    expect((await create({ name: "A" }, { "content-type": "text/plain" })).status).toBe(415)
    expect((await create({ name: "A", pad: "x".repeat(70 * 1024) })).status).toBe(413)
    expect((await create("[1,2]")).status).toBe(400)
    expect(memStore.channels).toBeUndefined()
  })
})

describe("PATCH /api/channels/[id]", () => {
  async function made(body: Record<string, unknown> = {}) {
    return (await (await create({ name: "Comfy", ...body })).json()).channel as { id: string }
  }

  it("renames, sets shows and overrides, and clears an override with null", async () => {
    const { id } = await made({ order: "inOrder" })
    const res = await patch(id, { name: "Cozy", showIds: ["tt0000002"], skipSpecials: false, order: null })
    expect(res.status).toBe(200)
    expect(memStore.channels![0]).toEqual({ id, name: "Cozy", showIds: ["tt0000002"], skipSpecials: false })
  })

  it("keeps the name when it only changes case, but not another channel's", async () => {
    const { id } = await made()
    await create({ name: "Action" })
    expect((await patch(id, { name: "COMFY" })).status).toBe(200)
    expect((await patch(id, { name: "action" })).status).toBe(400)
  })

  it("answers 404 for a channel that isn't there", async () => {
    expect((await patch("ch-nope", { name: "X" })).status).toBe(404)
  })

  it("replans picks only when the active channel changes", async () => {
    const { id } = await made()
    await patch(id, { showIds: ["tt0000001"] })
    expect(replans).toHaveLength(0)
    memStore.runtime.activeChannelId = id
    await patch(id, { showIds: ["tt0000002"] })
    expect(replans).toHaveLength(1)
  })

  it("shortens the binge under way when the active channel's count goes down", async () => {
    const { id } = await made({ bingeCount: 6 })
    memStore.runtime.activeChannelId = id
    memStore.runtime.nowPlaying = { showId: "tt0000001" } as AppStore["runtime"]["nowPlaying"]
    memStore.runtime.bingeRemaining = 5
    await patch(id, { bingeCount: 2 })
    expect(memStore.runtime.bingeRemaining).toBe(1)
    // Another channel's count leaves the binge alone.
    const other = (await (await create({ name: "Other", bingeCount: 6 })).json()).channel.id
    await patch(other, { bingeCount: 1 })
    expect(memStore.runtime.bingeRemaining).toBe(1)
  })
})

describe("DELETE /api/channels/[id]", () => {
  it("deletes a channel", async () => {
    const res = await create({ name: "Comfy" })
    const { id } = (await res.json()).channel
    expect((await del(id)).status).toBe(200)
    expect(memStore.channels).toEqual([])
    expect(replans).toHaveLength(0)
  })

  it("falls back to Everything when the active channel is deleted", async () => {
    const { id } = (await (await create({ name: "Comfy", showIds: ["tt0000001"] })).json()).channel
    memStore.runtime.activeChannelId = id
    memStore.runtime.running = true
    memStore.runtime.bingeRemaining = 2
    const res = await del(id)
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.runtime.activeChannelId).toBeNull()
    expect(memStore.runtime.bingeRemaining).toBe(0)
    expect(memStore.runtime.notice).toMatch(/Everything/)
    expect(replans).toHaveLength(1)
  })

  it("answers 404 for a channel that isn't there, and refuses cross-site", async () => {
    expect((await del("ch-nope")).status).toBe(404)
    await create({ name: "Comfy" })
    const id = memStore.channels![0]!.id
    expect((await del(id, { "sec-fetch-site": "cross-site" })).status).toBe(403)
    expect(memStore.channels).toHaveLength(1)
  })
})
