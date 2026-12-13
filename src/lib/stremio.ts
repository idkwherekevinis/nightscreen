import { spawn } from "child_process"
import { promisify } from "util"
import { execFile as execFileCb } from "child_process"
import fs from "fs"
import os from "os"

const execFile = promisify(execFileCb)

export function buildEpisodeDeepLink(imdbId: string, season: number, episode: number): string {
  const videoId = `${imdbId}:${season}:${episode}`
  return `stremio:///detail/series/${imdbId}/${videoId}?autoPlay=true`
}

export function buildShowDeepLink(imdbId: string): string {
  return `stremio:///detail/series/${imdbId}`
}

export type LaunchResult = {
  ok: boolean
  mock: boolean
  detail: string
  command?: string
}

async function commandExists(bin: string): Promise<boolean> {
  try {
    await execFile("which", [bin])
    return true
  } catch {
    return false
  }
}

/** Env Next may lack when started from a terminal without a full desktop session. */
function sessionEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  const uid = typeof process.getuid === "function" ? process.getuid() : 1000
  const runtime = env.XDG_RUNTIME_DIR || `/run/user/${uid}`

  env.DISPLAY = env.DISPLAY || ":0"
  env.XDG_RUNTIME_DIR = runtime

  if (!env.WAYLAND_DISPLAY) {
    const candidates = ["wayland-1", "wayland-0"]
    for (const name of candidates) {
      try {
        fs.accessSync(`${runtime}/${name}`)
        env.WAYLAND_DISPLAY = name
        break
      } catch {
        // keep looking
      }
    }
  }

  if (!env.DBUS_SESSION_BUS_ADDRESS) {
    const bus = `${runtime}/bus`
    try {
      fs.accessSync(bus)
      env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${bus}`
    } catch {
      // optional
    }
  }

  if (!env.HOME) env.HOME = os.homedir()
  return env
}

function runDetached(command: string, args: string[]): void {
  const env = sessionEnv()
  // Prefer systemd --user so the app joins the graphical session (Hyprland/Wayland).
  // Plain detached spawn from `next dev` often dies immediately with no window.
  const useSystemd = (() => {
    try {
      fs.accessSync(`${env.XDG_RUNTIME_DIR}/systemd/private`)
      return true
    } catch {
      return false
    }
  })()

  if (useSystemd) {
    const child = spawn(
      "systemd-run",
      [
        "--user",
        "--collect",
        "--quiet",
        `--working-directory=${env.HOME || os.homedir()}`,
        ...(env.DISPLAY ? [`--setenv=DISPLAY=${env.DISPLAY}`] : []),
        ...(env.WAYLAND_DISPLAY ? [`--setenv=WAYLAND_DISPLAY=${env.WAYLAND_DISPLAY}`] : []),
        ...(env.XDG_RUNTIME_DIR ? [`--setenv=XDG_RUNTIME_DIR=${env.XDG_RUNTIME_DIR}`] : []),
        ...(env.DBUS_SESSION_BUS_ADDRESS
          ? [`--setenv=DBUS_SESSION_BUS_ADDRESS=${env.DBUS_SESSION_BUS_ADDRESS}`]
          : []),
        command,
        ...args,
      ],
      { detached: true, stdio: "ignore", env },
    )
    child.unref()
    return
  }

  const child = spawn(command, args, {
    detached: true,
    stdio: "ignore",
    env,
  })
  child.unref()
}

async function stremioAlreadyRunning(): Promise<boolean> {
  try {
    const { stdout } = await execFile("pgrep", ["-x", "stremio"])
    return stdout.trim().length > 0
  } catch {
    return false
  }
}

export async function launchStremioDeepLink(
  deepLink: string,
  opts?: { mock?: boolean; autoConfirmStream?: boolean },
): Promise<LaunchResult> {
  const mock = opts?.mock ?? process.env.NIGHTSCREEN_MOCK === "1"

  if (mock) {
    return {
      ok: true,
      mock: true,
      detail: `Mock launch: ${deepLink}`,
      command: `mock ${deepLink}`,
    }
  }

  const hasStremio = await commandExists("stremio")
  const hasXdg = await commandExists("xdg-open")

  if (!hasStremio && !hasXdg) {
    return {
      ok: false,
      mock: false,
      detail:
        "Neither `stremio` nor `xdg-open` found. Install Stremio or enable mock launches.",
    }
  }

  try {
    // Desktop Stremio's single-instance handoff is flaky on Wayland/Hyprland.
    // Restarting with the episode URL is the reliable path for TV mode.
    if (hasStremio) {
      if (await stremioAlreadyRunning()) {
        try {
          await execFile("pkill", ["-x", "stremio"])
        } catch {
          // already gone
        }
        await new Promise((r) => setTimeout(r, 500))
      }
      runDetached("stremio", [deepLink])
    } else {
      runDetached("xdg-open", [deepLink])
    }
  } catch (err) {
    return {
      ok: false,
      mock: false,
      detail: err instanceof Error ? err.message : "Failed to launch Stremio",
    }
  }

  // Always hammer the top stream once the episode page loads.
  // Desktop Stremio ignores autoPlay; Enter on the stream list is the reliable path.
  const shouldAutoPick = opts?.autoConfirmStream !== false
  if (shouldAutoPick) {
    void pickTopStreamWithRetries().catch(() => undefined)
  }

  const via = hasStremio ? "stremio" : "xdg-open"
  return {
    ok: true,
    mock: false,
    detail: shouldAutoPick
      ? `Opened ${via}; will auto-pick top stream`
      : `Opened ${via} with episode deep link`,
    command: `${via} ${deepLink}`,
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function findStremioWindowId(): Promise<string | null> {
  if (!(await commandExists("xdotool"))) return null
  try {
    const { stdout } = await execFile(
      "xdotool",
      ["search", "--onlyvisible", "--class", "Stremio"],
      { env: sessionEnv() },
    )
    return stdout.trim().split("\n").filter(Boolean).at(-1) ?? null
  } catch {
    return null
  }
}

async function focusStremioWindow(id: string): Promise<void> {
  const env = sessionEnv()
  // Hyprland focus (Wayland compositor) + XWayland activate.
  if (await commandExists("hyprctl")) {
    try {
      await execFile("hyprctl", ["dispatch", "focuswindow", "class:Stremio"], { env })
    } catch {
      // Lua Hyprland variants may reject this; xdotool still helps for XWayland.
    }
  }
  await execFile("xdotool", ["windowactivate", "--sync", id], { env })
  await execFile("xdotool", ["windowfocus", "--sync", id], { env }).catch(() => undefined)
}

/** Press Enter on the stream list several times as addons finish loading. */
async function pickTopStreamWithRetries(): Promise<void> {
  if (!(await commandExists("xdotool"))) return

  // Absolute times from launch — covers slow Torrentio / addon responses.
  const attemptAtMs = [3500, 5500, 8000, 11000, 15000, 20000]
  const env = sessionEnv()
  let elapsed = 0

  for (const at of attemptAtMs) {
    await sleep(at - elapsed)
    elapsed = at
    const id = await findStremioWindowId()
    if (!id) continue
    try {
      await focusStremioWindow(id)
      // Top stream is usually highlighted once the list appears.
      await execFile("xdotool", ["key", "--window", id, "--clearmodifiers", "Return"], { env })
      await sleep(250)
      await execFile("xdotool", ["key", "--window", id, "--clearmodifiers", "Return"], { env })
    } catch {
      // keep retrying
    }
  }
}

let inhibitChild: ReturnType<typeof spawn> | null = null

export async function setStayAwake(enabled: boolean): Promise<string> {
  if (!enabled) {
    if (inhibitChild && !inhibitChild.killed) {
      inhibitChild.kill("SIGTERM")
      inhibitChild = null
      return "Released sleep inhibit"
    }
    return "Stay-awake already off"
  }

  if (inhibitChild && !inhibitChild.killed) {
    return "Stay-awake already on"
  }

  if (!(await commandExists("systemd-inhibit"))) {
    return "systemd-inhibit not available; laptop may still sleep"
  }

  inhibitChild = spawn(
    "systemd-inhibit",
    [
      "--what=idle:sleep",
      "--who=Nightscreen",
      "--why=Anime TV mode is running",
      "--mode=block",
      "sleep",
      "infinity",
    ],
    { stdio: "ignore", detached: true, env: sessionEnv() },
  )
  inhibitChild.unref()
  return "Holding idle/sleep inhibit"
}
