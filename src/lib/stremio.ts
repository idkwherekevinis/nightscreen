import { spawn, type ChildProcess } from "child_process"
import fs from "fs"
import os from "os"
import { currentOs, findExecutable } from "@/lib/platform"

export function buildEpisodeDeepLink(imdbId: string, season: number, episode: number): string {
  const videoId = `${imdbId}:${season}:${episode}`
  return `stremio:///detail/series/${imdbId}/${videoId}?autoPlay=true`
}

export function buildShowDeepLink(imdbId: string): string {
  return `stremio:///detail/series/${imdbId}`
}

/** Env Next may lack when started from a terminal without a full desktop session. */
function sessionEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  if (currentOs() !== "linux") return env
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

/**
 * The running keep-awake helper. Kept on globalThis because the production
 * build bundles this module more than once (server-rendered pages and API
 * routes): with a module-level handle, a stop in one copy couldn't release
 * the helper another copy started, and the laptop would never sleep.
 */
const globalForAwake = globalThis as typeof globalThis & { __nightscreenInhibit?: ChildProcess | null }

function isAlive(child: ChildProcess | null | undefined): child is ChildProcess {
  return !!child && child.exitCode === null && child.signalCode === null
}

/** End the helper and anything it started (systemd-inhibit's shell loop). */
function stopKeeper(child: ChildProcess) {
  if (currentOs() !== "windows" && child.pid) {
    try {
      // Started detached, so it leads its own process group.
      process.kill(-child.pid, "SIGTERM")
      return
    } catch {
      // Fall back to the helper alone.
    }
  }
  child.kill("SIGTERM")
}

export async function setStayAwake(enabled: boolean): Promise<string> {
  const current = globalForAwake.__nightscreenInhibit
  if (!enabled) {
    globalForAwake.__nightscreenInhibit = null
    if (isAlive(current)) {
      stopKeeper(current)
      return "Released sleep inhibit"
    }
    return "Stay-awake already off"
  }

  if (isAlive(current)) {
    return "Stay-awake already on"
  }

  const keeper = stayAwakeCommand()
  if (!keeper) {
    return "No way to hold off sleep on this system; the computer may still sleep"
  }

  const child = spawn(/*turbopackIgnore: true*/ keeper.command, keeper.args, {
    stdio: "ignore",
    detached: currentOs() !== "windows",
    windowsHide: true,
    env: sessionEnv(),
  })
  globalForAwake.__nightscreenInhibit = child
  const forget = () => {
    if (globalForAwake.__nightscreenInhibit === child) globalForAwake.__nightscreenInhibit = null
  }
  child.on("error", forget)
  child.on("exit", forget)
  child.unref()
  return keeper.label
}

/**
 * A long-running helper that keeps the computer awake until it's stopped:
 * systemd-inhibit on Linux, caffeinate on macOS, and a PowerShell call to
 * SetThreadExecutionState on Windows. Each one also ends by itself if the
 * Nightscreen server goes away.
 */
export function stayAwakeCommand(
  osName = currentOs(),
  find: (bin: string) => string | null = (bin) => findExecutable(bin),
  serverPid = process.pid,
): { command: string; args: string[]; label: string } | null {
  if (osName === "mac") {
    const caffeinate = find("caffeinate") ?? "/usr/bin/caffeinate"
    return { command: caffeinate, args: ["-i", "-w", String(serverPid)], label: "Holding idle sleep off (caffeinate)" }
  }
  if (osName === "windows") {
    const powershell = find("powershell") ?? "powershell.exe"
    // ES_CONTINUOUS | ES_SYSTEM_REQUIRED, held while the server process lives.
    const script = [
      "$sig = '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint esFlags);'",
      "$k = Add-Type -MemberDefinition $sig -Name Power -Namespace Nightscreen -PassThru",
      "[void]$k::SetThreadExecutionState([uint32]2147483649)",
      `while (Get-Process -Id ${serverPid} -ErrorAction SilentlyContinue) { Start-Sleep -Seconds 30 }`,
    ].join("; ")
    return {
      command: powershell,
      // Encoded so no quoting survives the trip through the Windows command line.
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-WindowStyle",
        "Hidden",
        "-EncodedCommand",
        Buffer.from(script, "utf16le").toString("base64"),
      ],
      label: "Holding sleep off while TV mode runs",
    }
  }
  const inhibit = find("systemd-inhibit")
  if (!inhibit) return null
  // The inhibit lasts as long as the command it runs. "sleep infinity" would
  // outlive a crashed server and keep the laptop awake for good, so the
  // command waits on the server's pid instead (like caffeinate -w above).
  const pid = Math.floor(serverPid)
  return {
    command: inhibit,
    args: [
      "--what=idle:sleep",
      "--who=Nightscreen",
      "--why=Anime TV mode is running",
      "--mode=block",
      "/bin/sh",
      "-c",
      `while kill -0 ${pid} 2>/dev/null; do sleep 30; done`,
    ],
    label: "Holding idle/sleep inhibit",
  }
}
