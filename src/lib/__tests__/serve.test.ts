import { EventEmitter } from "events"
import fs from "fs"
import os from "os"
import path from "path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { nextLaunch, supervise } = await import("../../../scripts/serve.cjs")

let dir = ""

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "nightscreen-serve-"))
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

function portOf(args: string[]): string {
  return args[args.indexOf("--port") + 1] ?? ""
}

/** A stand-in for the next process: stops when asked, like next does on SIGTERM. */
class FakeNext extends EventEmitter {
  killed: string[] = []
  /** Hold the exit back until the test sends it. */
  slow = false
  constructor(readonly host: string) {
    super()
  }
  kill(signal: string) {
    this.killed.push(signal)
    if (!this.slow) queueMicrotask(() => this.emit("exit", null, signal))
    return true
  }
}

function setWifi(on: boolean) {
  fs.writeFileSync(
    path.join(dir, "access.json"),
    JSON.stringify({ lan: on, pin: { salt: "ab", hash: "cd" } }),
  )
}

function run(slow = false) {
  const children: FakeNext[] = []
  const exits: number[] = []
  const supervisor = supervise({
    dataDir: dir,
    spawnNext: (host: string) => {
      const child = new FakeNext(host)
      child.slow = slow
      children.push(child)
      return child
    },
    onExit: (code: number) => exits.push(code),
    intervalMs: 5,
  })
  return { children, exits, supervisor }
}

describe("serve", () => {
  it("starts next on PORT, and on 3847 when PORT is unset", () => {
    const unset = nextLaunch({}, "127.0.0.1", "start")
    expect(unset[0]).toMatch(/next$/)
    expect(unset).toContain("start")
    expect(portOf(unset)).toBe("3847")
    expect(unset[unset.indexOf("--hostname") + 1]).toBe("127.0.0.1")

    expect(portOf(nextLaunch({ PORT: "" }, "127.0.0.1", "start"))).toBe("3847")

    const custom = nextLaunch({ PORT: "3999" }, "0.0.0.0", "dev")
    expect(custom).toContain("dev")
    expect(portOf(custom)).toBe("3999")
    expect(custom[custom.indexOf("--hostname") + 1]).toBe("0.0.0.0")
  })

  it("moves the server to the Wi-Fi and back when the setting is flipped, with no restart of this process", async () => {
    const { children, exits, supervisor } = run()
    expect(children.map((c) => c.host)).toEqual(["127.0.0.1"])

    setWifi(true)
    await vi.waitFor(() => expect(children.map((c) => c.host)).toEqual(["127.0.0.1", "0.0.0.0"]))
    expect(children[0].killed).toEqual(["SIGTERM"])

    setWifi(false)
    await vi.waitFor(() => expect(children.map((c) => c.host)).toEqual(["127.0.0.1", "0.0.0.0", "127.0.0.1"]))
    expect(children[1].killed).toEqual(["SIGTERM"])

    expect(exits).toEqual([])
    supervisor.stop("SIGTERM")
  })

  it("leaves the server alone while the setting stays the same", async () => {
    const { children, supervisor } = run()
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(children).toHaveLength(1)
    expect(children[0].killed).toEqual([])
    supervisor.stop("SIGTERM")
  })

  it("exits with the server's code when it stops on its own, so systemd restarts it", async () => {
    const { children, exits } = run()
    children[0].emit("exit", 1, null)
    expect(exits).toEqual([1])
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(children).toHaveLength(1)
  })

  it("does not start another server after a stop request, even mid-rebind", async () => {
    const { children, exits, supervisor } = run(true)
    setWifi(true)
    await vi.waitFor(() => expect(children[0].killed).toEqual(["SIGTERM"]))
    supervisor.stop("SIGTERM")
    children[0].emit("exit", null, "SIGTERM")
    expect(children).toHaveLength(1)
    expect(exits).toEqual([1])
  })
})
