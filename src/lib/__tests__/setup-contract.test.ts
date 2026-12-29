import { describe, expect, it } from "vitest"
import { stopCommand } from "@/lib/setup-contract"

describe("stopCommand", () => {
  it.each([
    ["linux", "systemctl --user stop nightscreen.service"],
    ["macos", "launchctl bootout gui/$(id -u)/is.wherekevin.nightscreen"],
    ["windows", "Stop-Process -Id (Get-NetTCPConnection -LocalPort 3847 -State Listen).OwningProcess -Force"],
  ] as const)("%s", (os, command) => {
    expect(stopCommand(os)).toBe(command)
  })
})
