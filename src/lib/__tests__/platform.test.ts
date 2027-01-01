import fs from "fs"
import os from "os"
import path from "path"
import { describe, expect, it } from "vitest"
import {
  canControlScreen,
  currentOs,
  disambiguateDisplayLabels,
  drmConnectorId,
  edidMonitorName,
  executableSearchPaths,
  findExecutable,
  findMediaBinary,
  findNiriSocket,
  installHint,
  linuxDisplays,
  listDisplays,
  macSerialDecimal,
  macUniqueScreenName,
  monitorsOn,
  parseMacDisplays,
} from "@/lib/platform"
import { exitReport, systemdRunArgs } from "@/lib/player"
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

  it("finds scoop mpv-git when there is no shim and PATH is stale", () => {
    expect(
      findExecutable("mpv", {
        platform: "win32",
        env: { Path: "C:\\Windows", USERPROFILE: "C:\\Users\\kevin" },
        exists: only("C:\\Users\\kevin\\scoop\\apps\\mpv-git\\current\\mpv.exe"),
        listDir: (dir) => (dir === "C:\\Users\\kevin\\scoop\\apps" ? ["mpv-git"] : []),
      }),
    ).toBe("C:\\Users\\kevin\\scoop\\apps\\mpv-git\\current\\mpv.exe")
  })

  it("finds mpv on the User Path scoop wrote after this process started", () => {
    expect(
      findExecutable("mpv", {
        platform: "win32",
        env: { Path: "C:\\Windows", USERPROFILE: "C:\\Users\\kevin" },
        registryPath: "C:\\Users\\kevin\\scoop\\apps\\mpv-git\\current",
        exists: only("C:\\Users\\kevin\\scoop\\apps\\mpv-git\\current\\mpv.exe"),
        listDir: () => [],
      }),
    ).toBe("C:\\Users\\kevin\\scoop\\apps\\mpv-git\\current\\mpv.exe")
  })

  it("honours $SCOOP for a custom scoop root", () => {
    expect(
      findExecutable("mpv", {
        platform: "win32",
        env: { Path: "", USERPROFILE: "C:\\Users\\k", SCOOP: "D:\\scoop" },
        exists: only("D:\\scoop\\apps\\mpv-git\\current\\mpv.exe"),
        listDir: () => [],
      }),
    ).toBe("D:\\scoop\\apps\\mpv-git\\current\\mpv.exe")
  })

  it("lists scoop mpv-git among the places it looks for mpv on Windows", () => {
    const places = executableSearchPaths("mpv", {
      platform: "win32",
      env: { Path: "C:\\Windows", USERPROFILE: "C:\\Users\\kevin" },
      listDir: () => [],
    })
    expect(places).toContain("PATH (C:\\Windows)")
    expect(places).toContain("C:\\Users\\kevin\\scoop\\apps\\mpv-git\\current\\mpv.exe")
    expect(places).toContain("C:\\Users\\kevin\\scoop\\shims\\mpv.exe")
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

  it("prefers mpv.exe over the mpv.com console wrapper on Windows", () => {
    expect(
      findExecutable("mpv", {
        platform: "win32",
        env: { Path: "C:\\Tools", PATHEXT: ".COM;.EXE;.BAT" },
        exists: only("C:\\Tools\\mpv.com", "C:\\Tools\\mpv.exe"),
      }),
    ).toBe("C:\\Tools\\mpv.exe")
  })

  it("returns null when the program is nowhere", () => {
    expect(findExecutable("mpv", { platform: "linux", env: { PATH: "/usr/bin" }, exists: () => false })).toBeNull()
  })
})

describe("findMediaBinary", () => {
  it("prefers FFMPEG_BIN and FFPROBE_BIN when they point at a file", () => {
    expect(
      findMediaBinary("ffmpeg", {
        platform: "linux",
        env: { PATH: "/usr/bin", FFMPEG_BIN: "/opt/ffmpeg/ffmpeg" },
        exists: only("/opt/ffmpeg/ffmpeg", "/usr/bin/ffmpeg"),
      }),
    ).toBe("/opt/ffmpeg/ffmpeg")
    expect(
      findMediaBinary("ffprobe", {
        platform: "linux",
        env: { PATH: "/usr/bin", FFPROBE_BIN: "/opt/ffmpeg/ffprobe" },
        exists: only("/opt/ffmpeg/ffprobe", "/usr/bin/ffprobe"),
      }),
    ).toBe("/opt/ffmpeg/ffprobe")
  })

  it("falls back to PATH when the override is missing", () => {
    expect(
      findMediaBinary("ffmpeg", {
        platform: "linux",
        env: { PATH: "/usr/bin", FFMPEG_BIN: "/missing/ffmpeg" },
        exists: only("/usr/bin/ffmpeg"),
      }),
    ).toBe("/usr/bin/ffmpeg")
  })
})

describe("installHint", () => {
  it("gives each system its own way to get mpv", () => {
    expect(installHint("mpv", "mac")).toMatch(/brew install mpv/)
    expect(installHint("mpv", "windows")).toMatch(/mpv\.exe/)
    expect(installHint("mpv", "linux")).toMatch(/package manager/)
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

  it("reports nothing when Nightscreen or a signal stopped mpv", () => {
    expect(exitReport(4, null)).toBeNull()
    expect(exitReport(143, null)).toBeNull()
    expect(exitReport(null, null)).toBeNull()
  })

  it("reports a stream mpv couldn't open, so the next one starts now", () => {
    expect(exitReport(2, null)).toEqual({ action: "failed", code: 2 })
    expect(exitReport(1, null)).toEqual({ action: "failed", code: 1 })
  })

  it("tags the report with the launch id, and drops a malformed one", () => {
    expect(exitReport(0, null, "abc-123")).toEqual({ action: "ended", launchId: "abc-123" })
    expect(exitReport(0, null, "bad id; rm")).toEqual({ action: "ended" })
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

  it("ties the Linux inhibit to the server's life, not 'sleep infinity'", () => {
    const args = stayAwakeCommand("linux", () => "/usr/bin/systemd-inhibit", 4242)?.args ?? []
    expect(args).not.toContain("infinity")
    expect(args.at(-1)).toBe("while kill -0 4242 2>/dev/null; do sleep 30; done")
  })
})

describe("systemdRunArgs", () => {
  it("runs Nightscreen's mpv under its own unit and passes the launch id", () => {
    const args = systemdRunArgs(
      { HOME: "/home/k", DISPLAY: ":0", NIGHTSCREEN_PORT: "3847", NIGHTSCREEN_LAUNCH_ID: "abc-1" },
      "bash",
      ["/app/scripts/mpv-play.sh", "--", "http://x/0"],
      { unit: "nightscreen-mpv", extraEnv: { NIGHTSCREEN_LAUNCH_ID: "abc-1" } },
    )
    expect(args).toContain("--unit=nightscreen-mpv")
    expect(args).toContain("--collect")
    expect(args).toContain("--setenv=NIGHTSCREEN_LAUNCH_ID=abc-1")
    expect(args).toContain("--setenv=DISPLAY=:0")
    expect(args.slice(-4)).toEqual(["bash", "/app/scripts/mpv-play.sh", "--", "http://x/0"])
  })

  it("gives other programs (Stremio) no fixed unit name", () => {
    const args = systemdRunArgs({ HOME: "/home/k" }, "/usr/bin/stremio", [])
    expect(args.some((a) => a.startsWith("--unit="))).toBe(false)
  })
})

describe("screen control on Linux", () => {
  const withDir = (fn: (dir: string) => void) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-screen-"))
    try {
      fn(dir)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }

  it("finds niri's socket in the runtime folder when NIRI_SOCKET isn't set", () => {
    withDir((dir) => {
      fs.writeFileSync(path.join(dir, "wayland-1"), "")
      fs.writeFileSync(path.join(dir, "niri.wayland-1.123.sock"), "")
      expect(findNiriSocket(dir, {})).toBe(path.join(dir, "niri.wayland-1.123.sock"))
    })
  })

  it("prefers NIRI_SOCKET, and finds nothing without niri", () => {
    withDir((dir) => {
      expect(findNiriSocket(dir, { NIRI_SOCKET: "/x/niri.sock" })).toBe("/x/niri.sock")
      expect(findNiriSocket(dir, {})).toBeNull()
      expect(findNiriSocket(path.join(dir, "missing"), {})).toBeNull()
    })
  })

  it("reads the monitors' state from DRM", () => {
    withDir((dir) => {
      expect(monitorsOn(dir)).toBeNull()
      const output = (name: string, status: string, dpms: string) => {
        fs.mkdirSync(path.join(dir, name))
        fs.writeFileSync(path.join(dir, name, "status"), `${status}\n`)
        fs.writeFileSync(path.join(dir, name, "dpms"), `${dpms}\n`)
      }
      output("card1-HDMI-A-1", "disconnected", "Off")
      expect(monitorsOn(dir)).toBeNull()
      output("card1-DP-1", "connected", "Off")
      expect(monitorsOn(dir)).toBe(false)
      fs.writeFileSync(path.join(dir, "card1-DP-1", "dpms"), "On\n")
      expect(monitorsOn(dir)).toBe(true)
    })
  })

  it("is off limits away from Linux", () => {
    if (process.platform === "linux") return
    expect(canControlScreen()).toBe(false)
  })
})

/** Minimal 128-byte EDID with a monitor-name descriptor (tag 0xFC). */
function edidWithName(name: string): Buffer {
  const buf = Buffer.alloc(128)
  buf[0] = 0x00
  buf.fill(0xff, 1, 7)
  buf[7] = 0x00
  const offset = 54
  buf[offset + 3] = 0xfc
  const text = name.slice(0, 13)
  buf.write(text, offset + 5, text.length, "ascii")
  if (text.length < 13) buf[offset + 5 + text.length] = 0x0a
  return buf
}

describe("linux display enumeration", () => {
  const withDir = (fn: (dir: string) => void) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-displays-"))
    try {
      fn(dir)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }

  const output = (dir: string, name: string, status: string, edid?: Buffer) => {
    fs.mkdirSync(path.join(dir, name))
    fs.writeFileSync(path.join(dir, name, "status"), `${status}\n`)
    if (edid) fs.writeFileSync(path.join(dir, name, "edid"), edid)
  }

  it("strips the cardN- prefix to the connector mpv uses", () => {
    expect(drmConnectorId("card1-DP-1")).toBe("DP-1")
    expect(drmConnectorId("card0-HDMI-A-1")).toBe("HDMI-A-1")
    expect(drmConnectorId("card0-eDP-1")).toBe("eDP-1")
    expect(drmConnectorId("card0")).toBeNull()
    expect(drmConnectorId("renderD128")).toBeNull()
  })

  it("reads the EDID monitor name, and ignores a short or nameless blob", () => {
    expect(edidMonitorName(edidWithName("DELL U2720Q"))).toBe("DELL U2720Q")
    expect(edidMonitorName(Buffer.alloc(16))).toBeNull()
    expect(edidMonitorName(Buffer.alloc(128))).toBeNull()
  })

  it("lists connected outputs, skips disconnected ones, and labels from EDID", () => {
    withDir((dir) => {
      output(dir, "card0", "connected")
      output(dir, "card1-HDMI-A-1", "disconnected")
      output(dir, "card1-DP-1", "connected", edidWithName("LG HDR 4K"))
      output(dir, "card0-eDP-1", "connected")
      fs.mkdirSync(path.join(dir, "card1-DP-2"))
      expect(linuxDisplays(dir)).toEqual([
        { id: "DP-1", label: "LG HDR 4K", primary: false },
        { id: "eDP-1", label: "eDP-1", primary: true },
      ])
    })
  })

  it("marks the first output primary when there is no internal panel", () => {
    withDir((dir) => {
      output(dir, "card1-HDMI-A-1", "connected")
      output(dir, "card1-DP-1", "connected")
      expect(linuxDisplays(dir).map((d) => [d.id, d.primary])).toEqual([
        ["DP-1", true],
        ["HDMI-A-1", false],
      ])
    })
  })

  it("returns an empty list when the DRM folder is missing", () => {
    expect(linuxDisplays(path.join(os.tmpdir(), "ns-displays-missing-" + Date.now()))).toEqual([])
  })

  it("appends the connector id only when two labels would match", () => {
    withDir((dir) => {
      output(dir, "card1-DP-1", "connected", edidWithName("LG ULTRAGEAR"))
      output(dir, "card1-HDMI-A-1", "connected", edidWithName("LG ULTRAGEAR"))
      output(dir, "card0-eDP-1", "connected")
      expect(linuxDisplays(dir)).toEqual([
        { id: "DP-1", label: "LG ULTRAGEAR · DP-1", primary: false },
        { id: "eDP-1", label: "eDP-1", primary: true },
        { id: "HDMI-A-1", label: "LG ULTRAGEAR · HDMI-A-1", primary: false },
      ])
    })
  })
})

describe("disambiguateDisplayLabels", () => {
  it("leaves unique labels alone", () => {
    expect(
      disambiguateDisplayLabels([
        { id: "DP-1", label: "LG HDR 4K", primary: false },
        { id: "eDP-1", label: "eDP-1", primary: true },
      ]),
    ).toEqual([
      { id: "DP-1", label: "LG HDR 4K", primary: false },
      { id: "eDP-1", label: "eDP-1", primary: true },
    ])
  })
})

describe("mac display enumeration", () => {
  const fixture = {
    SPDisplaysDataType: [
      {
        _name: "Apple M2",
        spdisplays_ndrvs: [
          {
            _name: "Color LCD",
            spdisplays_main: "spdisplays_yes",
            spdisplays_connection_type: "spdisplays_internal",
          },
          {
            _name: "DELL U2720Q",
            spdisplays_connection_type: "spdisplays_displayport",
          },
        ],
      },
    ],
  }

  it("uses the display name mpv matches, and the main-display flag", () => {
    expect(parseMacDisplays(fixture)).toEqual([
      { id: "Color LCD", label: "Color LCD", primary: true },
      { id: "DELL U2720Q", label: "DELL U2720Q", primary: false },
    ])
  })

  it("returns an empty list for junk JSON", () => {
    expect(parseMacDisplays(null)).toEqual([])
    expect(parseMacDisplays({})).toEqual([])
    expect(parseMacDisplays({ SPDisplaysDataType: "nope" })).toEqual([])
  })

  it("gives colliding names mpv uniqueName ids and disambiguated labels", () => {
    // 0x324c4853 = 843860051, 0x3346384c = 860239948
    expect(macSerialDecimal("324c4853")).toBe("843860051")
    expect(macUniqueScreenName("DELL U2414H", "843860051")).toBe("DELL U2414H (843860051)")
    expect(
      parseMacDisplays({
        SPDisplaysDataType: [
          {
            spdisplays_ndrvs: [
              {
                _name: "DELL U2414H",
                "_spdisplays_display-serial-number": "324c4853",
                spdisplays_main: "spdisplays_yes",
              },
              {
                _name: "DELL U2414H",
                "_spdisplays_display-serial-number": "3346384c",
              },
              { _name: "Color LCD" },
            ],
          },
        ],
      }),
    ).toEqual([
      { id: "DELL U2414H (843860051)", label: "DELL U2414H · DELL U2414H (843860051)", primary: true },
      { id: "DELL U2414H (860239948)", label: "DELL U2414H · DELL U2414H (860239948)", primary: false },
      { id: "Color LCD", label: "Color LCD", primary: false },
    ])
  })

  it("keeps a shared name when serials cannot tell the displays apart", () => {
    expect(
      parseMacDisplays({
        SPDisplaysDataType: [
          {
            spdisplays_ndrvs: [
              { _name: "C27JG5x", "_spdisplays_display-serial-number": "3055324d" },
              { _name: "C27JG5x", "_spdisplays_display-serial-number": "3055324d" },
            ],
          },
        ],
      }),
    ).toEqual([
      { id: "C27JG5x", label: "C27JG5x · C27JG5x", primary: true },
      { id: "C27JG5x", label: "C27JG5x · C27JG5x", primary: false },
    ])
  })
})

describe("listDisplays", () => {
  it("never throws", async () => {
    await expect(listDisplays()).resolves.toEqual(expect.any(Array))
  })
})
