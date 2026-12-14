import { execFile as execFileCb } from "child_process"
import fs from "fs"
import { promisify } from "util"
import { activeSourceUrls } from "@/lib/sources"
import { STREAM_SERVER } from "@/lib/streams"
import { readStore } from "@/lib/store"

const execFile = promisify(execFileCb)

export type CheckStatus = "ok" | "warn" | "fail"

export type HealthCheck = {
  id: string
  label: string
  status: CheckStatus
  detail: string
  /** What to do about it, when something needs doing. */
  fix?: string
}

export type HealthReport = {
  checkedAt: string
  ok: boolean
  checks: HealthCheck[]
}

async function which(bin: string): Promise<boolean> {
  try {
    await execFile("which", [bin])
    return true
  } catch {
    return false
  }
}

async function mpvVersion(): Promise<string | null> {
  try {
    const { stdout } = await execFile("mpv", ["--version"], { timeout: 3000 })
    return stdout.split("\n")[0]?.trim() || "mpv"
  } catch {
    return null
  }
}

async function streamServerUp(): Promise<boolean> {
  try {
    const res = await fetch(`${STREAM_SERVER}/stats.json`, {
      cache: "no-store",
      signal: AbortSignal.timeout(1500),
    })
    return res.ok
  } catch {
    return false
  }
}

function hasDisplay(): boolean {
  if (process.env.WAYLAND_DISPLAY || process.env.DISPLAY) return true
  const uid = typeof process.getuid === "function" ? process.getuid() : 1000
  const runtime = process.env.XDG_RUNTIME_DIR || `/run/user/${uid}`
  return ["wayland-0", "wayland-1"].some((name) => fs.existsSync(`${runtime}/${name}`))
    || fs.existsSync("/tmp/.X11-unix/X0")
}

export type HealthProbes = {
  which: (bin: string) => Promise<boolean>
  mpvVersion: () => Promise<string | null>
  streamServerUp: () => Promise<boolean>
  hasDisplay: () => boolean
  serverScriptExists: () => boolean
}

const realProbes: HealthProbes = {
  which,
  mpvVersion,
  streamServerUp,
  hasDisplay,
  serverScriptExists: () => fs.existsSync("/opt/stremio/server.js"),
}

/** Everything Nightscreen needs to play, in the order people should fix it. */
export async function runHealthCheck(probes: HealthProbes = realProbes): Promise<HealthReport> {
  const [store, sources, mpv, hasStremio, hasNode, serverUp, hasCurl, hasInhibit] =
    await Promise.all([
      readStore(),
      activeSourceUrls(),
      probes.mpvVersion(),
      probes.which("stremio"),
      probes.which("node"),
      probes.streamServerUp(),
      probes.which("curl"),
      probes.which("systemd-inhibit"),
    ])

  const checks: HealthCheck[] = []
  const mock = store.policy.mockLaunch

  if (mock) {
    checks.push({
      id: "mock",
      label: "Mock launches",
      status: "warn",
      detail: "Mock launches are on, so nothing actually plays.",
      fix: "Turn off Mock launches under Behavior.",
    })
  }

  checks.push(
    mpv
      ? { id: "mpv", label: "mpv player", status: "ok", detail: mpv }
      : {
          id: "mpv",
          label: "mpv player",
          status: mock ? "warn" : "fail",
          detail: "mpv isn't installed or isn't on PATH.",
          fix: "Install mpv from your package manager, e.g. `sudo pacman -S mpv` or `sudo apt install mpv`.",
        },
  )

  if (serverUp) {
    checks.push({
      id: "stream-server",
      label: "Stremio streaming server",
      status: "ok",
      detail: `Running at ${STREAM_SERVER}.`,
    })
  } else if (hasStremio || (probes.serverScriptExists() && hasNode)) {
    checks.push({
      id: "stream-server",
      label: "Stremio streaming server",
      status: "ok",
      detail: "Not running yet. Nightscreen starts it when an episode plays.",
    })
  } else {
    checks.push({
      id: "stream-server",
      label: "Stremio streaming server",
      status: mock ? "warn" : "fail",
      detail: `Nothing answers at ${STREAM_SERVER}, and Stremio isn't installed to start it.`,
      fix: "Install Stremio (it includes the streaming server), or set NIGHTSCREEN_STREAM_SERVER to a running one.",
    })
  }

  checks.push(
    sources.length > 0
      ? {
          id: "sources",
          label: "Stream sources",
          status: "ok",
          detail: `${sources.length} addon${sources.length === 1 ? "" : "s"} turned on.`,
        }
      : {
          id: "sources",
          label: "Stream sources",
          status: "fail",
          detail: "No stream addons are turned on, so no episode can be found.",
          fix: "Add or turn on an addon under Stream sources.",
        },
  )

  const shows = store.shows.filter((s) => s.enabled).length
  checks.push(
    shows > 0
      ? { id: "shelf", label: "Shelf", status: "ok", detail: `${shows} show${shows === 1 ? "" : "s"} on rotation.` }
      : {
          id: "shelf",
          label: "Shelf",
          status: "fail",
          detail: "No shows are turned on.",
          fix: "Add a show from search or the top anime list.",
        },
  )

  checks.push(
    probes.hasDisplay()
      ? { id: "display", label: "Screen", status: "ok", detail: "A desktop session is available." }
      : {
          id: "display",
          label: "Screen",
          status: mock ? "ok" : "warn",
          detail: "No desktop session was found, so mpv may not be able to open a window.",
          fix: "Run Nightscreen from your desktop session, or install the user service with `anime --setup`.",
        },
  )

  checks.push(
    hasCurl
      ? { id: "curl", label: "Auto-advance", status: "ok", detail: "curl is available to report finished episodes." }
      : {
          id: "curl",
          label: "Auto-advance",
          status: "warn",
          detail: "curl is missing, so the next episode waits for the runtime timer instead of starting when one ends.",
          fix: "Install curl.",
        },
  )

  if (store.policy.stayAwake && !hasInhibit) {
    checks.push({
      id: "stay-awake",
      label: "Keep awake",
      status: "warn",
      detail: "systemd-inhibit isn't available, so the computer may still go to sleep.",
      fix: "Change your power settings to stop sleep while plugged in.",
    })
  }

  return {
    checkedAt: new Date().toISOString(),
    ok: checks.every((c) => c.status !== "fail"),
    checks,
  }
}
