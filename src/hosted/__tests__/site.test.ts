import fs from "node:fs"
import path from "node:path"
import { expect, it } from "vitest"
import { updateCommand } from "../commands"
import { isPhoneOrTablet } from "../device"

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15"

it.each([
  ["an iPhone", { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0)", maxTouchPoints: 5 }, true],
  ["an Android tablet", { userAgent: "Mozilla/5.0 (Linux; Android 16; Tab)", maxTouchPoints: 5 }, true],
  ["an iPad posing as a Mac", { userAgent: MAC, maxTouchPoints: 5 }, true],
  ["a Mac", { userAgent: MAC, maxTouchPoints: 0 }, false],
  ["a Windows laptop with touch", { userAgent: "Mozilla/5.0 (Windows NT 10.0)", maxTouchPoints: 10 }, false],
])("tells %s apart", (_, device, expected) => {
  expect(isPhoneOrTablet(device)).toBe(expected)
})

it("quotes the install folder for the shell it runs in", () => {
  expect(updateCommand("linux", "/home/me/it's here")).toContain(`cd '/home/me/it'\\''s here' && git pull`)
  expect(updateCommand("windows", "C:\\it's here")).toContain("cd 'C:\\it''s here'; ")
})

it("invokes npm.cmd in the Windows PowerShell update command", () => {
  const command = updateCommand("windows", null)
  expect(command).toContain("npm.cmd ci")
  expect(command).toContain("npm.cmd run build")
  expect(command).not.toMatch(/(?<!\.)\bnpm\s+(ci|run)\b/)
})

it("has no inline scripts for the site's policy to block", () => {
  const html = fs.readFileSync(path.join(__dirname, "../../../hosted/index.html"), "utf8")
  const scripts = [...html.matchAll(/<script([^>]*)>([^<]*)<\/script>/g)]
  expect(scripts.length).toBeGreaterThan(0)
  for (const [, attributes, body] of scripts) {
    expect(attributes).toContain('src="/')
    expect(body).toBe("")
  }
})
