import fs from "fs"
import os from "os"
import path from "path"
import { afterEach, describe, expect, it, vi } from "vitest"

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe("paths", () => {
  it("uses the checkout's folders by default", async () => {
    vi.stubEnv("NIGHTSCREEN_DATA_DIR", "")
    vi.stubEnv("NIGHTSCREEN_APP_ROOT", "")
    const paths = await import("@/lib/paths")
    expect(paths.dataPath("store.json")).toBe(path.join(process.cwd(), "data", "store.json"))
    expect(paths.scriptPath("mpv-play.sh")).toBe(path.join(process.cwd(), "scripts", "mpv-play.sh"))
  })

  it("lets the desktop app keep data in the user folder and code elsewhere", async () => {
    const data = fs.mkdtempSync(path.join(os.tmpdir(), "nightscreen-data-"))
    const appRoot = fs.mkdtempSync(path.join(os.tmpdir(), "nightscreen-app-"))
    fs.mkdirSync(path.join(appRoot, "data"))
    fs.writeFileSync(
      path.join(appRoot, "data", "default-shelf.json"),
      JSON.stringify({ shows: [{ id: "tt1", imdbId: "tt1", name: "Only Show", enabled: true, weight: 1 }] }),
    )
    vi.stubEnv("NIGHTSCREEN_DATA_DIR", data)
    vi.stubEnv("NIGHTSCREEN_APP_ROOT", appRoot)
    try {
      const { readStore } = await import("@/lib/store")
      const store = await readStore()
      expect(store.shows.map((s) => s.name)).toEqual(["Only Show"])
      expect(fs.existsSync(path.join(data, "store.json"))).toBe(true)
    } finally {
      fs.rmSync(data, { recursive: true, force: true })
      fs.rmSync(appRoot, { recursive: true, force: true })
    }
  })

  it("ships every mpv script the player loads with the desktop app and the checkout", () => {
    // The checkout (systemd service, `anime`) reads scripts/ from the working
    // folder; desktop/prepare.mjs copies the whole folder into app-root.
    for (const name of [
      "mpv-play.sh",
      "mpv-nightscreen-close.lua",
      "mpv-prefer-dialogue-subs.lua",
      "mpv-skip.lua",
    ]) {
      expect(fs.existsSync(path.join(process.cwd(), "scripts", name)), name).toBe(true)
    }
    const prepare = fs.readFileSync(path.join(process.cwd(), "desktop", "prepare.mjs"), "utf8")
    expect(prepare).toMatch(/cpSync\(path\.join\(root, "scripts"\), path\.join\(appRoot, "scripts"\)/)
  })
})
