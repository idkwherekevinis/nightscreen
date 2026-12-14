import { describe, expect, it } from "vitest"
import { currentOs, findExecutable, installHint } from "@/lib/platform"
import { exitReport } from "@/lib/player"
import { stayAwakeCommand } from "@/lib/stremio"

const only = (...files: string[]) => (file: string) => files.includes(file)

describe("currentOs", () => {
  it("names the three systems", () => {
    expect(currentOs("linux")).toBe("linux")
    expect(currentOs("darwin")).toBe("mac")
    expect(currentOs("win32")).toBe("windows")
  })
})

describe("findExecutable", () => {
  it("finds a program on PATH", () => {
    const found = findExecutable("mpv", {
      platform: "linux",
      env: { PATH: "/usr/bin:/home/k/bin" },
      exists: only("/home/k/bin/mpv"),
    })
    expect(found).toBe("/home/k/bin/mpv")
  })

  it("finds Homebrew's mpv when a Mac app starts with a bare PATH", () => {
    const found = findExecutable("mpv", {
      platform: "darwin",
      env: { PATH: "/usr/bin:/bin", HOME: "/Users/k" },
      exists: only("/opt/homebrew/bin/mpv"),
    })
    expect(found).toBe("/opt/homebrew/bin/mpv")
  })

  it("adds .exe on Windows and checks Scoop", () => {
    expect(
      findExecutable("mpv", {
        platform: "win32",
        env: { Path: "C:\\Tools;C:\\Windows", PATHEXT: ".COM;.EXE" },
        exists: only("C:\\Tools\\mpv.exe"),
      }),
    ).toBe("C:\\Tools\\mpv.exe")
    expect(
      findExecutable("mpv", {
        platform: "win32",
        env: { Path: "", USERPROFILE: "C:\\Users\\k" },
        exists: only("C:\\Users\\k\\scoop\\shims\\mpv.exe"),
      }),
    ).toBe("C:\\Users\\k\\scoop\\shims\\mpv.exe")
  })

  it("finds Stremio 4 where its Windows installer puts it", () => {
    expect(
      findExecutable("stremio", {
        platform: "win32",
        env: { Path: "", LOCALAPPDATA: "C:\\Users\\k\\AppData\\Local" },
        exists: only("C:\\Users\\k\\AppData\\Local\\Programs\\LNV\\Stremio-4\\stremio.exe"),
      }),
    ).toBe("C:\\Users\\k\\AppData\\Local\\Programs\\LNV\\Stremio-4\\stremio.exe")
  })

  it("prefers NIGHTSCREEN_MPV when it points at a file", () => {
    const found = findExecutable("mpv", {
      platform: "linux",
      env: { PATH: "/usr/bin", NIGHTSCREEN_MPV: "/opt/mpv/mpv" },
      exists: only("/opt/mpv/mpv", "/usr/bin/mpv"),
    })
    expect(found).toBe("/opt/mpv/mpv")
  })

  it("returns null when the program is nowhere", () => {
    expect(findExecutable("mpv", { platform: "linux", env: { PATH: "/usr/bin" }, exists: () => false })).toBeNull()
  })
})

describe("installHint", () => {
  it("gives each system its own way to get mpv", () => {
    expect(installHint("mpv", "mac")).toMatch(/brew install mpv/)
    expect(installHint("mpv", "windows")).toMatch(/mpv\.exe/)
    expect(installHint("mpv", "linux")).toMatch(/apt install mpv/)
  })
})

describe("exitReport", () => {
  it("moves on when an episode reaches its end", () => {
    expect(exitReport(0, null)).toEqual({ action: "ended" })
  })

  it("stops and remembers the spot when the player is closed by hand", () => {
    expect(exitReport(7, "612 1420\n")).toEqual({ action: "closed", position: 612, duration: 1420 })
    expect(exitReport(7, null)).toEqual({ action: "closed", position: -1, duration: -1 })
    expect(exitReport(7, "nope")).toEqual({ action: "closed", position: -1, duration: -1 })
  })

  it("reports nothing when Nightscreen stopped mpv or mpv failed", () => {
    expect(exitReport(4, null)).toBeNull()
    expect(exitReport(1, null)).toBeNull()
    expect(exitReport(null, null)).toBeNull()
  })
})

describe("stayAwakeCommand", () => {
  it("uses caffeinate on a Mac, tied to the server's life", () => {
    const cmd = stayAwakeCommand("mac", () => "/usr/bin/caffeinate", 4242)
    expect(cmd?.args).toEqual(["-i", "-w", "4242"])
  })

  it("uses PowerShell on Windows, encoded", () => {
    const cmd = stayAwakeCommand("windows", () => null, 4242)
    expect(cmd?.command).toBe("powershell.exe")
    const encoded = cmd?.args.at(-1) ?? ""
    const script = Buffer.from(encoded, "base64").toString("utf16le")
    expect(script).toMatch(/SetThreadExecutionState/)
    expect(script).toMatch(/Get-Process -Id 4242/)
  })

  it("uses systemd-inhibit on Linux, and nothing when it's missing", () => {
    expect(stayAwakeCommand("linux", () => "/usr/bin/systemd-inhibit")?.command).toBe("/usr/bin/systemd-inhibit")
    expect(stayAwakeCommand("linux", () => null)).toBeNull()
  })
})
