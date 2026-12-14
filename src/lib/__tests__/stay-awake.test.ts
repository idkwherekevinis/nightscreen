import { execFileSync, type ChildProcess } from "child_process"
import { promises as fs } from "fs"
import os from "os"
import path from "path"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

/**
 * The keep-awake helper on Linux, with a stand-in systemd-inhibit that just
 * runs the command it's given (the loop that waits on the server's pid).
 */
let dir: string
const g = globalThis as { __nightscreenInhibit?: ChildProcess | null }

beforeAll(async () => {
  if (process.platform !== "linux") return
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "ns-awake-"))
  const fake = path.join(dir, "systemd-inhibit")
  // Drop the four --options and run the rest, as systemd-inhibit would.
  await fs.writeFile(fake, ["#!/bin/sh", "shift 4", 'exec "$@"', ""].join("\n"), { mode: 0o755 })
  process.env.NIGHTSCREEN_SYSTEMD_INHIBIT = fake
})

afterAll(async () => {
  const child = g.__nightscreenInhibit
  if (child?.pid) {
    try {
      process.kill(-child.pid, "SIGKILL")
    } catch {
      // gone
    }
  }
  delete process.env.NIGHTSCREEN_SYSTEMD_INHIBIT
  if (dir) await fs.rm(dir, { recursive: true, force: true })
})

function groupAlive(pgid: number): boolean {
  try {
    execFileSync("pgrep", ["-g", String(pgid)])
    return true
  } catch {
    return false
  }
}

describe.runIf(process.platform === "linux")("stay awake on Linux", () => {
  it("is released by another copy of the module, helper and all", async () => {
    // The production build bundles stremio.ts twice: Start in one, Stop in the other.
    const first = await import("@/lib/stremio")
    expect(await first.setStayAwake(true)).toMatch(/inhibit/)
    const child = g.__nightscreenInhibit!
    expect(child.pid).toBeGreaterThan(0)
    await vi.waitFor(() => expect(groupAlive(child.pid!)).toBe(true))

    vi.resetModules()
    const second = await import("@/lib/stremio")
    expect(second).not.toBe(first)
    expect(await second.setStayAwake(true)).toBe("Stay-awake already on")
    expect(await second.setStayAwake(false)).toBe("Released sleep inhibit")

    // The waiting loop and its sleep are gone too, not just the first process.
    await vi.waitFor(() => expect(groupAlive(child.pid!)).toBe(false), { timeout: 3000 })
    expect(g.__nightscreenInhibit).toBeNull()
  })
})
