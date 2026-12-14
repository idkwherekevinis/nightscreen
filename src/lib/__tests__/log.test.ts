import fs from "fs"
import os from "os"
import path from "path"
import { afterEach, describe, expect, it, vi } from "vitest"

const cwd = process.cwd()
let dir = ""

afterEach(() => {
  process.chdir(cwd)
  if (dir) fs.rmSync(dir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe("logEvent", () => {
  it("starts a new log once the old one passes 5 MB", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "nightscreen-log-"))
    fs.mkdirSync(path.join(dir, "data"))
    fs.writeFileSync(path.join(dir, "data", "nightscreen.log"), "x".repeat(6 * 1024 * 1024))
    process.chdir(dir)
    vi.resetModules()
    vi.spyOn(console, "log").mockImplementation(() => undefined)
    const { logEvent } = await import("@/lib/log")

    logEvent("test", "hello")

    const current = fs.readFileSync(path.join(dir, "data", "nightscreen.log"), "utf8")
    expect(current.trim().split("\n")).toHaveLength(1)
    expect(fs.statSync(path.join(dir, "data", "nightscreen.log.1")).size).toBeGreaterThan(5e6)
  })

  it("keeps the log readable by its owner only", async () => {
    if (process.platform === "win32") return
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "nightscreen-log-"))
    process.chdir(dir)
    vi.resetModules()
    vi.spyOn(console, "log").mockImplementation(() => undefined)
    const { logEvent } = await import("@/lib/log")
    logEvent("test", "hello")
    expect(fs.statSync(path.join(dir, "data")).mode & 0o777).toBe(0o700)
    expect(fs.statSync(path.join(dir, "data", "nightscreen.log")).mode & 0o777).toBe(0o600)
  })

  it("tightens a log an older version left world-readable", async () => {
    if (process.platform === "win32") return
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "nightscreen-log-"))
    fs.mkdirSync(path.join(dir, "data"))
    fs.writeFileSync(path.join(dir, "data", "nightscreen.log"), "", { mode: 0o644 })
    process.chdir(dir)
    vi.resetModules()
    vi.spyOn(console, "log").mockImplementation(() => undefined)
    const { logEvent } = await import("@/lib/log")
    logEvent("test", "hello")
    expect(fs.statSync(path.join(dir, "data", "nightscreen.log")).mode & 0o777).toBe(0o600)
  })
})
