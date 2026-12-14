import fs from "fs"
import os from "os"
import path from "path"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { DEFAULT_STORE, type AppStore, type SourceRow } from "@/lib/types"

let memStore: AppStore
vi.mock("@/lib/store", () => ({
  readStore: async () => structuredClone(memStore),
  updateStore: async (mutator: (s: AppStore) => AppStore | void) => {
    const current = structuredClone(memStore)
    memStore = structuredClone(mutator(current) ?? current)
    return structuredClone(memStore)
  },
}))
vi.mock("@/lib/log", () => ({ logEvent: () => undefined }))

const route = await import("@/app/api/sources/route")
const { builtInSources, folderSourceId, sourceId } = await import("@/lib/sources")
const { clearFolderCache } = await import("@/lib/local-library")

function call(method: "GET" | "POST" | "PUT" | "DELETE", body?: unknown) {
  const request = new Request("http://127.0.0.1:3847/api/sources", {
    method,
    headers: { "content-type": "application/json", host: "127.0.0.1:3847" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const handler = { GET: () => route.GET(), POST: route.POST, PUT: route.PUT, DELETE: route.DELETE }[method]
  return handler(request)
}

let dir: string
let lib: string
let other: string

beforeAll(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "ns-src-")))
  lib = path.join(dir, "Anime")
  other = path.join(dir, "More")
  fs.mkdirSync(path.join(lib, "Frieren"), { recursive: true })
  fs.mkdirSync(other)
  fs.writeFileSync(path.join(lib, "Frieren", "Frieren - 01.mkv"), "x")
  fs.writeFileSync(path.join(lib, "Frieren", "Frieren - 02.mkv"), "x")
  fs.writeFileSync(path.join(lib, "Someone Else - 01.mkv"), "x")
  fs.writeFileSync(path.join(dir, "file.mkv"), "x")
})

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

beforeEach(() => {
  clearFolderCache()
  memStore = structuredClone({
    ...DEFAULT_STORE,
    shows: [
      { id: "tt1", imdbId: "tt1", name: "Frieren", runtimeMinutes: 24, enabled: true, weight: 1, episodeCount: 28, addedAt: "" },
    ],
  })
})

describe("folders in /api/sources", () => {
  it("adds a folder, keeps the built-in addons exactly, and lists folders first", async () => {
    const res = await call("POST", { kind: "folder", path: `${lib}/` })
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(memStore.sources).toEqual([
      { kind: "folder", path: lib, name: "Anime", enabled: true },
      ...builtInSources(),
    ])
    expect(data.sources[0]).toEqual({ kind: "folder", path: lib, name: "Anime", enabled: true, id: folderSourceId(lib) })
    expect(data.usingDefaults).toBe(false)
    expect(data.folders).toEqual([
      expect.objectContaining({ path: lib, videos: 3, matched: 2, shows: [{ id: "tt1", name: "Frieren", files: 2 }] }),
    ])
  })

  it("refuses paths that aren't readable folders", async () => {
    for (const bad of ["Anime", path.join(dir, "missing"), path.join(dir, "file.mkv"), "", 7]) {
      const res = await call("POST", { kind: "folder", path: bad })
      expect(res.status).toBe(400)
      expect((await res.json()).error).toEqual(expect.any(String))
    }
    expect(memStore.sources).toBeUndefined()
  })

  it("refuses the same folder twice", async () => {
    await call("POST", { kind: "folder", path: lib })
    const res = await call("POST", { kind: "folder", path: lib })
    expect(res.status).toBe(409)
  })

  it("toggles, reorders and removes folders by id, and checks new ones", async () => {
    await call("POST", { kind: "folder", path: lib })
    const shown = (await (await call("GET")).json()).sources as Array<SourceRow & { id: string }>
    const torrentio = shown.find((row) => row.kind !== "folder")!
    const res = await call("PUT", {
      sources: [
        { kind: "folder", path: other, enabled: true },
        { ...shown[0], enabled: false },
        torrentio,
      ],
    })
    expect(res.status).toBe(200)
    expect(memStore.sources).toEqual([
      { kind: "folder", path: other, enabled: true },
      { kind: "folder", path: lib, name: "Anime", enabled: false },
      builtInSources()[0],
    ])
    expect(torrentio.id).toBe(sourceId(builtInSources()[0]!.url))
  })

  it("rejects a PUT whose new folder doesn't check out, and saves nothing", async () => {
    await call("POST", { kind: "folder", path: lib })
    const before = structuredClone(memStore.sources)
    const res = await call("PUT", { sources: [{ kind: "folder", path: "/definitely/not/here" }] })
    expect(res.status).toBe(400)
    expect(memStore.sources).toEqual(before)
  })

  it("never stores a folder row the server didn't check", async () => {
    const { sanitizeSources } = await import("@/lib/sources")
    expect(sanitizeSources([{ kind: "folder", path: "/etc", enabled: true }], [])).toEqual([])
  })

  it("rescans on request", async () => {
    await call("POST", { kind: "folder", path: lib })
    fs.writeFileSync(path.join(lib, "Frieren", "Frieren - 03.mkv"), "x")
    try {
      const data = await (await call("POST", { rescan: true })).json()
      expect(data.folders[0]).toMatchObject({ videos: 4, matched: 3 })
    } finally {
      fs.rmSync(path.join(lib, "Frieren", "Frieren - 03.mkv"))
    }
  })

  it("keeps folders when going back to the built-in addons", async () => {
    await call("POST", { kind: "folder", path: lib })
    await call("PUT", { sources: [{ kind: "folder", id: folderSourceId(lib), enabled: true }] })
    await call("DELETE")
    expect(memStore.sources).toEqual([
      { kind: "folder", path: lib, enabled: true },
      ...builtInSources(),
    ])
  })

  it("still adds addons the old way (unchanged check)", async () => {
    const res = await call("POST", { url: "ftp://nope" })
    expect(res.status).toBe(400)
  })
})
