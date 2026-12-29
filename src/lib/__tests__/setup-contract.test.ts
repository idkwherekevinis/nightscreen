import { describe, expect, it } from "vitest"
import { stopCommand } from "@/lib/setup-contract"

describe("stopCommand", () => {
  it.each([
    ["linux", "systemctl --user stop nightscreen.service"],
    ["macos", "launchctl bootout gui/$(id -u)/is.wherekevin.nightscreen"],
    ["windows", "schtasks /End /TN Nightscreen"],
  ] as const)("%s", (os, command) => {
    expect(stopCommand(os)).toBe(command)
  })
})
