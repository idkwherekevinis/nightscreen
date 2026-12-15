import { execFile as execFileCb } from "child_process"
import fs from "fs"
import os from "os"
import path from "path"
import { promisify } from "util"

/**
 * The parts of Nightscreen that differ between Linux, macOS and Windows:
 * finding mpv and Stremio, and checking for or stopping a running mpv.
 */

const execFile = promisify(execFileCb)

export type OsName = "linux" | "mac" | "windows"

export function currentOs(platform: NodeJS.Platform = process.platform): OsName {
  if (platform === "win32") return "windows"
  if (platform === "darwin") return "mac"
  return "linux"
}

/**
 * Places programs are installed that aren't always on PATH. Apps started from
 * the macOS Dock get a bare PATH without Homebrew, and Windows installers
 * rarely add themselves to PATH at all.
 */
function knownLocations(name: string, osName: OsName, env: Record<string, string | undefined>): string[] {
  const home = env.HOME || env.USERPROFILE || os.homedir()
  if (osName === "mac") {
    const dirs = ["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin", path.posix.join(home, ".nix-profile/bin")]
    const out = dirs.map((d) => path.posix.join(/*turbopackIgnore: true*/ d, name))
    if (name === "mpv") {
      out.push("/Applications/mpv.app/Contents/MacOS/mpv", path.posix.join(home, "Applications/mpv.app/Contents/MacOS/mpv"))
    }
    return out
  }
  if (osName === "windows") {
    const programFiles = env.ProgramFiles || "C:\\Program Files"
    const programFilesX86 = env["ProgramFiles(x86)"] || "C:\\Program Files (x86)"
    const localAppData = env.LOCALAPPDATA || path.win32.join(home, "AppData", "Local")
    const programData = env.ProgramData || "C:\\ProgramData"
    const exe = `${name}.exe`
    const out = [
      path.win32.join(home, "scoop", "shims", exe),
      path.win32.join(programData, "chocolatey", "bin", exe),
      path.win32.join(localAppData, "Microsoft", "WinGet", "Links", exe),
      path.win32.join(programFiles, name, exe),
      path.win32.join(programFilesX86, name, exe),
    ]
    if (name === "mpv") {
      out.push(path.win32.join(localAppData, "Programs", "mpv", exe))
    }
    if (name === "stremio") {
      out.push(path.win32.join(localAppData, "Programs", "LNV", "Stremio-4", exe))
      out.push(path.win32.join(programFiles, "Stremio", exe))
    }
    return out
  }
  return ["/usr/local/bin", "/usr/bin", "/bin", "/snap/bin", "/var/lib/flatpak/exports/bin"].map((d) =>
    path.posix.join(/*turbopackIgnore: true*/ d, name),
  )
}

function isFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

export type FindOptions = {
  platform?: NodeJS.Platform
  env?: Record<string, string | undefined>
  exists?: (file: string) => boolean
}

/**
 * Full path to a program, or null. NIGHTSCREEN_MPV, NIGHTSCREEN_STREMIO and so
 * on (the name in capitals) point straight at one; then PATH; then the usual
 * install folders for this system.
 */
export function findExecutable(name: string, opts: FindOptions = {}): string | null {
  const env = opts.env ?? process.env
  const exists = opts.exists ?? isFile
  const osName = currentOs(opts.platform)
  const join = osName === "windows" ? path.win32.join : path.posix.join

  const override = env[`NIGHTSCREEN_${name.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`]
  if (override && exists(override)) return override

  const pathVar = env.PATH ?? env.Path ?? ""
  const dirs = pathVar.split(osName === "windows" ? ";" : ":").filter(Boolean)
  const exts = osName === "windows" ? windowsExtensions(env.PATHEXT) : [""]
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir, name + ext)
      if (exists(candidate)) return candidate
    }
  }
  for (const candidate of knownLocations(name, osName, env)) {
    if (exists(candidate)) return candidate
  }
  return null
}

/**
 * Extensions to try on Windows, .exe first. PATHEXT usually lists .COM first,
 * and mpv ships an mpv.com console wrapper beside mpv.exe: started through the
 * wrapper, the pid Nightscreen holds isn't mpv's own.
 */
function windowsExtensions(pathext: string | undefined): string[] {
  const listed = (pathext || ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean).map((e) => e.toLowerCase())
  return [".exe", ...listed.filter((e) => e !== ".exe")]
}

/** Where Stremio's desktop app lives on a Mac, if it's installed. */
export function macStremioApp(exists: (file: string) => boolean = fs.existsSync): string | null {
  const home = process.env.HOME || os.homedir()
  for (const app of ["/Applications/Stremio.app", path.join(home, "Applications/Stremio.app")]) {
    if (exists(/*turbopackIgnore: true*/ app)) return app
  }
  return null
}

/** True while the process with this id runs. */
export function isPidAlive(pid: number | undefined): boolean {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    // EPERM: it exists but belongs to someone else.
    return (err as NodeJS.ErrnoException).code === "EPERM"
  }
}

/**
 * Stop one process and what it started, and nothing else: the process group
 * of a detached child on Linux and macOS, the process tree on Windows.
 */
export async function killProcessTree(pid: number | undefined, detached: boolean): Promise<void> {
  if (!pid) return
  if (currentOs() === "windows") {
    await execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }).catch(() => undefined)
    return
  }
  try {
    process.kill(detached ? -pid : pid, "SIGTERM")
  } catch {
    // Already gone.
  }
}

/** True while a process with this program name runs (mpv, not mpv-something). */
export async function isProcessRunning(name: string): Promise<boolean> {
  if (currentOs() === "windows") {
    try {
      const { stdout } = await execFile("tasklist", ["/FI", `IMAGENAME eq ${name}.exe`, "/NH", "/FO", "CSV"], {
        windowsHide: true,
      })
      return stdout.toLowerCase().includes(`"${name}.exe"`)
    } catch {
      return false
    }
  }
  try {
    await execFile("pgrep", ["-x", name])
    return true
  } catch {
    return false
  }
}

/** Stop every process with this program name. */
export async function killProcesses(name: string): Promise<void> {
  if (currentOs() === "windows") {
    await execFile("taskkill", ["/IM", `${name}.exe`, "/F", "/T"], { windowsHide: true }).catch(() => undefined)
    return
  }
  await execFile("pkill", ["-x", name]).catch(() => undefined)
}

/** How to install something on this system, for the setup check. */
export function installHint(tool: "mpv" | "stremio", osName: OsName = currentOs()): string {
  if (tool === "mpv") {
    if (osName === "mac") return "Install mpv with `brew install mpv`, or set NIGHTSCREEN_MPV to the mpv program."
    if (osName === "windows") {
      return "Install mpv (https://mpv.io/installation, or `scoop install mpv`), or set NIGHTSCREEN_MPV to mpv.exe."
    }
    return "Install mpv from your package manager, e.g. `sudo pacman -S mpv` or `sudo apt install mpv`."
  }
  return "Install Stremio from https://www.stremio.com/downloads (it includes the streaming server), or set NIGHTSCREEN_STREAM_SERVER to a running one."
}

/**
 * niri's control socket: NIRI_SOCKET when set, else the newest niri.*.sock in
 * the runtime folder. A systemd user service doesn't inherit NIRI_SOCKET.
 */
export function findNiriSocket(runtimeDir: string, env: Record<string, string | undefined> = process.env): string | null {
  if (env.NIRI_SOCKET) return env.NIRI_SOCKET
  try {
    const found = fs
      .readdirSync(/*turbopackIgnore: true*/ runtimeDir)
      .filter((name) => /^niri\..+\.sock$/.test(name))
      .map((name) => {
        const file = path.join(/*turbopackIgnore: true*/ runtimeDir, name)
        return { file, mtime: fs.statSync(file).mtimeMs }
      })
      .sort((a, b) => b.mtime - a.mtime)
    return found[0]?.file ?? null
  } catch {
    return null
  }
}

/** niri and the environment to run it in, or null when this isn't a niri session we can reach. */
function niriCommand(): { bin: string; env: NodeJS.ProcessEnv } | null {
  if (currentOs() !== "linux") return null
  const uid = typeof process.getuid === "function" ? process.getuid() : 1000
  const runtime = process.env.XDG_RUNTIME_DIR || `/run/user/${uid}`
  const socket = findNiriSocket(runtime)
  const bin = findExecutable("niri")
  if (!socket || !bin) return null
  return { bin, env: { ...process.env, XDG_RUNTIME_DIR: runtime, NIRI_SOCKET: socket } }
}

/** True when Nightscreen can switch this computer's monitors off and on (niri on Linux). */
export function canControlScreen(): boolean {
  return niriCommand() !== null
}

/** Turn every monitor off or on through niri. Rejects when niri isn't reachable or refuses. */
export async function setMonitorsPower(on: boolean): Promise<void> {
  const niri = niriCommand()
  if (!niri) throw new Error("Screen control needs niri")
  await execFile(niri.bin, ["msg", "action", on ? "power-on-monitors" : "power-off-monitors"], {
    env: niri.env,
    timeout: 5000,
  })
}

/**
 * Whether the monitors are on, read from the kernel: a connected output's
 * `dpms` file says On or Off. niri can't report it, and it turns monitors back
 * on by itself on keyboard or mouse input. Any connected output on counts as
 * on. Null when the kernel shows no connected output.
 */
export function monitorsOn(drmDir = "/sys/class/drm"): boolean | null {
  let states: string[]
  try {
    states = fs
      .readdirSync(/*turbopackIgnore: true*/ drmDir)
      .filter((name) => /^card\d+-/.test(name))
      .flatMap((name) => {
        const read = (file: string) =>
          fs.readFileSync(path.join(/*turbopackIgnore: true*/ drmDir, name, file), "utf8").trim()
        try {
          return read("status") === "connected" ? [read("dpms")] : []
        } catch {
          return []
        }
      })
  } catch {
    return null
  }
  if (states.length === 0) return null
  return states.includes("On")
}
