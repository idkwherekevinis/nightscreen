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
