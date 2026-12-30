import { execFileSync } from "child_process"
import fs from "fs"
import os from "os"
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

  it("clears a leftover Turbopack cache before the production build", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as {
      scripts: { prebuild?: string }
    }
    expect(pkg.scripts.prebuild).toBe("node scripts/clean-turbopack-cache.cjs")

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nightscreen-prebuild-"))
    const cache = path.join(dir, ".next", "cache", "turbopack")
    fs.mkdirSync(cache, { recursive: true })
    fs.writeFileSync(path.join(cache, "CURRENT"), "stale")
    fs.mkdirSync(path.join(dir, "scripts"))
    fs.copyFileSync(
      path.join(root, "scripts", "clean-turbopack-cache.cjs"),
      path.join(dir, "scripts", "clean-turbopack-cache.cjs"),
    )
    try {
      execFileSync(process.execPath, ["scripts/clean-turbopack-cache.cjs"], { cwd: dir })
      expect(fs.existsSync(cache)).toBe(false)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
