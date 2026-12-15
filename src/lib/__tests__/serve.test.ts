import fs from "fs"
import os from "os"
import path from "path"
import { afterEach, describe, expect, it } from "vitest"

const { nextLaunch } = await import("../../../scripts/serve.cjs")

let dir = ""

afterEach(() => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true })
  dir = ""
})

function portOf(args: string[]): string {
  return args[args.indexOf("--port") + 1] ?? ""
}

describe("serve", () => {
  it("starts next on PORT, and on 3847 when PORT is unset", () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "nightscreen-serve-"))

    const unset = nextLaunch({}, dir, "start")
    expect(unset.args[0]).toMatch(/next$/)
    expect(unset.args).toContain("start")
    expect(portOf(unset.args)).toBe("3847")
    expect(unset.args[unset.args.indexOf("--hostname") + 1]).toBe("127.0.0.1")
    expect(unset.host).toBe("127.0.0.1")

    expect(portOf(nextLaunch({ PORT: "" }, dir, "start").args)).toBe("3847")

    const custom = nextLaunch({ PORT: "3999" }, dir, "dev")
    expect(custom.args).toContain("dev")
    expect(portOf(custom.args)).toBe("3999")
    expect(custom.host).toBe("127.0.0.1")
  })
})
