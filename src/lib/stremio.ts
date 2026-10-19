import { spawn } from "child_process"
import { promisify } from "util"
import { execFile as execFileCb } from "child_process"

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

function runDetached(command: string, args: string[]): void {
  const child = spawn(command, args, {
    detached: true,
    stdio: "ignore",
    env: process.env,
  })
  child.unref()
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

  try {
    if (hasStremio) {
      runDetached("stremio", [deepLink])
    } else if (hasXdg) {
      runDetached("xdg-open", [deepLink])
    } else {
      return {
        ok: false,
        mock: false,
        detail:
          "Neither `stremio` nor `xdg-open` found. Install Stremio or enable mock launches.",
      }
    }
  } catch (err) {
    return {
      ok: false,
      mock: false,
      detail: err instanceof Error ? err.message : "Failed to launch Stremio",
    }
  }

  if (opts?.autoConfirmStream) {
    // Give the Stremio UI a moment to open the stream list, then confirm.
    setTimeout(() => {
      void pressEnterForStream().catch(() => undefined)
    }, 3500)
  }

  return {
    ok: true,
    mock: false,
    detail: hasStremio ? "Opened with stremio" : "Opened with xdg-open",
    command: hasStremio ? `stremio ${deepLink}` : `xdg-open ${deepLink}`,
  }
}

async function pressEnterForStream(): Promise<void> {
  if (!(await commandExists("xdotool"))) return
  try {
    // Focus a Stremio window if we can find one, then press Enter.
    const { stdout } = await execFile("xdotool", ["search", "--name", "Stremio"])
    const id = stdout.trim().split("\n").filter(Boolean)[0]
    if (id) {
      await execFile("xdotool", ["windowactivate", "--sync", id])
      await execFile("xdotool", ["key", "--clearmodifiers", "Return"])
    }
  } catch {
    // Best-effort only — stream pick can still be manual.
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
    { stdio: "ignore", detached: true },
  )
  inhibitChild.unref()
  return "Holding idle/sleep inhibit"
}
