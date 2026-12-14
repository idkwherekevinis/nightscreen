import { promises as fs } from "fs"
import os from "os"
import path from "path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

let dir: string
let cwd: string

beforeEach(async () => {
  cwd = process.cwd()
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "nightscreen-store-"))
  await fs.mkdir(path.join(dir, "data"))
  process.chdir(dir)
  vi.resetModules()
})

afterEach(async () => {
  vi.restoreAllMocks()
  process.chdir(cwd)
  await fs.rm(dir, { recursive: true, force: true })
})

describe("store", () => {
  it("creates the store once when many readers start together", async () => {
    await fs.writeFile(
      path.join(dir, "data", "default-shelf.json"),
      JSON.stringify({ shows: [{ id: "a", imdbId: "tt1", name: "A", enabled: true }] }),
    )
    const { readStore } = await import("@/lib/store")
    const stores = await Promise.all(Array.from({ length: 10 }, () => readStore()))
    expect(stores.every((s) => s.shows.length === 1)).toBe(true)
    const leftovers = (await fs.readdir(path.join(dir, "data"))).filter((f) => f.endsWith(".tmp"))
    expect(leftovers).toEqual([])
  })

  it("doesn't lose updates made at the same time", async () => {
    const { updateStore, readStore } = await import("@/lib/store")
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        updateStore((s) => {
          s.progress[`show-${i}`] = `ep-${i}`
        }),
      ),
    )
    const store = await readStore()
    expect(Object.keys(store.progress)).toHaveLength(20)
  })

  it("keeps saving after one write fails", async () => {
    const { updateStore, readStore } = await import("@/lib/store")
    await readStore() // seed the file

    const original = fs.rename
    const spy = vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("disk full"))
    await expect(
      updateStore((s) => {
        s.progress.a = "1"
      }),
    ).rejects.toThrow("disk full")
    spy.mockImplementation(original)

    await updateStore((s) => {
      s.progress.b = "2"
    })
    const store = await readStore()
    expect(store.progress.b).toBe("2")
  })
})
