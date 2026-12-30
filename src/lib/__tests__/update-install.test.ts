import { execFileSync } from "child_process"
import fs from "fs"
import path from "path"
import { describe, expect, it } from "vitest"

const root = process.cwd()

describe("in-app update install", () => {
  it("keeps npm from omitting build tools when NODE_ENV is production", () => {
    const npmrc = fs.readFileSync(path.join(root, ".npmrc"), "utf8")
    expect(npmrc).toMatch(/^include=dev$/m)

    const include = execFileSync("npm", ["config", "get", "include"], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, NODE_ENV: "production" },
    }).trim()
    expect(include.split(/[,\s]+/).filter(Boolean)).toContain("dev")
  })
})
