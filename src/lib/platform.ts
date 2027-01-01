import { execFile as execFileCb, execFileSync } from "child_process"
import fs from "fs"
import os from "os"
import path from "path"
import { promisify } from "util"
import type { Display } from "@/lib/types"

/**
 * The parts of Nightscreen that differ between Linux, macOS and Windows:
 * finding mpv, Stremio, ffmpeg and ffprobe, and checking for or stopping a
 * running mpv.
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
function knownLocations(
  name: string,
  osName: OsName,
  env: Record<string, string | undefined>,
  listDir: (dir: string) => string[] = defaultListDir,
): string[] {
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
      path.win32.join(programData, "chocolatey", "bin", exe),
      path.win32.join(localAppData, "Microsoft", "WinGet", "Links", exe),
      path.win32.join(programFiles, name, exe),
      path.win32.join(programFilesX86, name, exe),
    ]
    out.push(...scoopLocations(name, osName, env, home, listDir))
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

function defaultListDir(dir: string): string[] {
  try {
    return fs.readdirSync(/*turbopackIgnore: true*/ dir)
  } catch {
    return []
  }
}

/** Scoop roots: $SCOOP, the user install, $SCOOP_GLOBAL, and the machine install. */
function scoopRoots(env: Record<string, string | undefined>, home: string): string[] {
  const programData = env.ProgramData || "C:\\ProgramData"
  return [...new Set([env.SCOOP, path.win32.join(home, "scoop"), env.SCOOP_GLOBAL, path.win32.join(programData, "scoop")].filter((root): root is string => !!root))]
}

/**
 * Scoop shims, the app's own `current` folder, and for mpv any scoop app that
 * ships `current\mpv.exe` (the extras `mpv-git` package does not create a shim).
 */
function scoopLocations(
  name: string,
  osName: OsName,
  env: Record<string, string | undefined>,
  home: string,
  listDir: (dir: string) => string[],
): string[] {
  if (osName !== "windows") return []
  const exe = `${name}.exe`
  const out: string[] = []
  for (const root of scoopRoots(env, home)) {
    out.push(path.win32.join(root, "shims", exe))
    out.push(path.win32.join(root, "apps", name, "current", exe))
    if (name === "mpv") {
      out.push(path.win32.join(root, "apps", "mpv-git", "current", exe))
      const apps = path.win32.join(root, "apps")
      for (const app of listDir(apps)) {
        out.push(path.win32.join(apps, app, "current", exe))
      }
    }
  }
  return out
}

function registryPathValue(key: string, env: Record<string, string | undefined>): string {
  try {
    const out = execFileSync("reg", ["query", key, "/v", "Path"], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 3000,
    })
    const match = out.match(/Path\s+REG_(?:EXPAND_)?SZ\s+(.*)$/im)
    const raw = match?.[1]?.trim() ?? ""
    return raw.replace(/%([^%]+)%/g, (_, name: string) => env[name] ?? env[name.toUpperCase()] ?? "")
  } catch {
    return ""
  }
}

/** Machine and User Path as currently stored, so a process started before an install still sees it. */
function windowsRegistryPath(env: Record<string, string | undefined>): string {
  const machine = registryPathValue(
    "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment",
    env,
  )
  const user = registryPathValue("HKCU\\Environment", env)
  return [machine, user].filter(Boolean).join(";")
}

export type FindOptions = {
  platform?: NodeJS.Platform
  env?: Record<string, string | undefined>
  exists?: (file: string) => boolean
  listDir?: (dir: string) => string[]
  registryPath?: string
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
  const registryPath =
    osName === "windows" ? (opts.registryPath ?? (opts.env ? "" : windowsRegistryPath(env))) : ""
  const dirs = [...pathVar.split(osName === "windows" ? ";" : ":"), ...registryPath.split(";")].filter(Boolean)
  const exts = osName === "windows" ? windowsExtensions(env.PATHEXT) : [""]
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir, name + ext)
      if (exists(candidate)) return candidate
    }
  }
  for (const candidate of knownLocations(name, osName, env, opts.listDir ?? defaultListDir)) {
    if (exists(candidate)) return candidate
  }
  return null
}

/** Places findExecutable looks, for the setup check when a program is missing. */
export function executableSearchPaths(name: string, opts: FindOptions = {}): string[] {
  const env = opts.env ?? process.env
  const osName = currentOs(opts.platform)
  const overrideName = `NIGHTSCREEN_${name.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`
  const places: string[] = []
  if (env[overrideName]) places.push(`${overrideName}=${env[overrideName]}`)
  const pathVar = env.PATH ?? env.Path ?? ""
  if (pathVar) places.push(`PATH (${pathVar})`)
  else places.push("PATH")
  if (osName === "windows") places.push("the current Machine and User Path")
  places.push(...knownLocations(name, osName, env, opts.listDir ?? defaultListDir))
  return [...new Set(places)]
}

/**
 * ffmpeg or ffprobe. FFMPEG_BIN / FFPROBE_BIN win when they point at a file;
 * otherwise the same search as other programs (PATH, then usual install folders).
 */
export function findMediaBinary(kind: "ffmpeg" | "ffprobe", opts: FindOptions = {}): string | null {
  const env = opts.env ?? process.env
  const exists = opts.exists ?? isFile
  const override = env[kind === "ffmpeg" ? "FFMPEG_BIN" : "FFPROBE_BIN"]?.trim()
  if (override && exists(override)) return override
  return findExecutable(kind, opts)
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
    return "Install mpv with your package manager, or set NIGHTSCREEN_MPV to the mpv program."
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

/** Linux internal panels, used as the best-effort primary when present. */
const INTERNAL_CONNECTOR = /^(eDP|LVDS|DSI)-/

/**
 * Connector name mpv uses (`DP-1`, `HDMI-A-1`, `eDP-1`) from a DRM sysfs
 * folder (`card1-DP-1`). Null when the name isn't a connector.
 */
export function drmConnectorId(folder: string): string | null {
  const match = /^card\d+-(.+)$/.exec(folder)
  return match?.[1] ?? null
}

/**
 * Monitor name from an EDID blob (descriptor tag 0xFC), or null when the
 * blob is too short or has no parseable name.
 */
export function edidMonitorName(edid: Buffer): string | null {
  if (edid.length < 128) return null
  for (const offset of [54, 72, 90, 108]) {
    if (edid[offset] !== 0 || edid[offset + 1] !== 0 || edid[offset + 2] !== 0) continue
    if (edid[offset + 3] !== 0xfc) continue
    const raw = edid.subarray(offset + 5, offset + 18).toString("latin1")
    const name = raw.split("\n")[0]!.replace(/\0/g, "").trim()
    if (name) return name
  }
  return null
}

/**
 * Connected DRM outputs under `drmDir`. Disconnected connectors and folders
 * that aren't `cardN-…` are skipped. Label is the EDID monitor name when
 * parseable, otherwise the connector id. Primary is the first internal panel
 * (`eDP` / `LVDS` / `DSI`), otherwise the first connected output in name order.
 */
export function linuxDisplays(drmDir = "/sys/class/drm"): Display[] {
  let names: string[]
  try {
    names = fs.readdirSync(/*turbopackIgnore: true*/ drmDir)
  } catch {
    return []
  }
  const found: { id: string; label: string }[] = []
  for (const name of names) {
    const id = drmConnectorId(name)
    if (!id) continue
    const dir = path.join(/*turbopackIgnore: true*/ drmDir, name)
    try {
      if (fs.readFileSync(path.join(dir, "status"), "utf8").trim() !== "connected") continue
    } catch {
      continue
    }
    let label = id
    try {
      const parsed = edidMonitorName(fs.readFileSync(path.join(dir, "edid")))
      if (parsed) label = parsed
    } catch {
      // No EDID: keep the connector name.
    }
    found.push({ id, label })
  }
  found.sort((a, b) => a.id.localeCompare(b.id))
  const primaryId = found.find((d) => INTERNAL_CONNECTOR.test(d.id))?.id ?? found[0]?.id
  return disambiguateDisplayLabels(found.map((d) => ({ ...d, primary: d.id === primaryId })))
}

/**
 * When two connected displays share a label, append ` · <id>` to those labels
 * only. Unique labels stay as they are. Applied after Linux and macOS
 * enumeration so the settings list can tell identical monitors apart.
 */
export function disambiguateDisplayLabels(displays: Display[]): Display[] {
  const counts = new Map<string, number>()
  for (const display of displays) {
    counts.set(display.label, (counts.get(display.label) ?? 0) + 1)
  }
  return displays.map((display) =>
    (counts.get(display.label) ?? 0) > 1 ? { ...display, label: `${display.label} · ${display.id}` } : display,
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function macPrimaryFlag(value: unknown): boolean {
  if (value === true) return true
  if (typeof value !== "string") return false
  const flag = value.toLowerCase()
  return flag === "spdisplays_yes" || flag === "yes" || flag === "true"
}

/**
 * Decimal serial mpv's `--screen-name` matches (`NSScreen.serialNumber`).
 * `system_profiler` reports the same value in hex.
 */
export function macSerialDecimal(raw: unknown): string | null {
  if (typeof raw !== "string" && typeof raw !== "number") return null
  const text = String(raw).trim()
  if (!text || text === "0" || !/^[0-9a-fA-F]+$/.test(text)) return null
  const value = Number.parseInt(text, 16) >>> 0
  return value === 0 ? null : String(value)
}

/** mpv `uniqueName`: display name with a trailing ` (N)` stripped, plus decimal serial. */
export function macUniqueScreenName(name: string, serialDecimal: string): string {
  return `${name.replace(/ \(\d+\)$/i, "")} (${serialDecimal})`
}

type MacDraft = Display & { serial: string | null }

function macDisplayFrom(entry: Record<string, unknown>): MacDraft | null {
  const name = typeof entry._name === "string" ? entry._name.trim() : ""
  if (!name) return null
  return {
    id: name,
    label: name,
    primary: macPrimaryFlag(entry.spdisplays_main),
    serial: macSerialDecimal(entry["_spdisplays_display-serial-number"]),
  }
}

/**
 * When two macOS displays share a name, mpv's `--screen-name=<name>` always
 * hits the first match. mpv also accepts `uniqueName` (`Name (serial)`), so
 * colliding names with distinct serials get that id. If the serial is missing
 * or the same on both, mpv cannot tell them apart: both stay listed with the
 * shared name, and `--screen-name` opens whichever NSScreen comes first.
 */
function uniquifyMacIds(drafts: MacDraft[]): Display[] {
  const nameCounts = new Map<string, number>()
  const serialCounts = new Map<string, number>()
  for (const draft of drafts) {
    nameCounts.set(draft.id, (nameCounts.get(draft.id) ?? 0) + 1)
    if (draft.serial) serialCounts.set(draft.serial, (serialCounts.get(draft.serial) ?? 0) + 1)
  }
  return drafts.map(({ serial, ...display }) => {
    if ((nameCounts.get(display.id) ?? 0) < 2) return display
    if (!serial || (serialCounts.get(serial) ?? 0) > 1) return display
    return { ...display, id: macUniqueScreenName(display.id, serial) }
  })
}

/**
 * Displays from `system_profiler SPDisplaysDataType -json`. `id` is the
 * display name mpv's `--screen-name` matches on macOS, or mpv's uniqueName
 * when two displays share a name and have distinct serials. Primary comes
 * from `spdisplays_main`; if none is marked, the first display is primary.
 */
export function parseMacDisplays(raw: unknown): Display[] {
  if (!isRecord(raw) || !Array.isArray(raw.SPDisplaysDataType)) return []
  const found: MacDraft[] = []
  const take = (entry: unknown) => {
    if (!isRecord(entry)) return
    const display = macDisplayFrom(entry)
    if (display) found.push(display)
  }
  for (const gpu of raw.SPDisplaysDataType) {
    if (!isRecord(gpu)) continue
    if (Array.isArray(gpu.spdisplays_ndrvs)) {
      for (const ndrv of gpu.spdisplays_ndrvs) take(ndrv)
    } else {
      take(gpu)
    }
  }
  if (found.length > 0 && !found.some((d) => d.primary)) found[0]!.primary = true
  return disambiguateDisplayLabels(uniquifyMacIds(found))
}

/**
 * Connected displays on this computer. Any failure (missing sysfs, profiler
 * error, unknown OS) is an empty list, never a thrown error.
 */
export async function listDisplays(): Promise<Display[]> {
  try {
    const osName = currentOs()
    if (osName === "linux") return linuxDisplays()
    if (osName === "mac") {
      const { stdout } = await execFile("system_profiler", ["SPDisplaysDataType", "-json"], {
        timeout: 8000,
        maxBuffer: 2 * 1024 * 1024,
      })
      return parseMacDisplays(JSON.parse(stdout) as unknown)
    }
    return []
  } catch {
    return []
  }
}
