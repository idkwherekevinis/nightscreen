import { execFile as execFileCb } from "child_process"
import fs from "fs"
import { promisify } from "util"
import { currentOs, executableSearchPaths, findExecutable, installHint, macStremioApp, type OsName } from "@/lib/platform"
import { getFolderScan } from "@/lib/local-library"
import { activeFolderPaths, activeSourceUrls } from "@/lib/sources"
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
  if (bin === "stremio" && currentOs() === "mac" && macStremioApp()) return true
  return findExecutable(bin) !== null
}

async function mpvVersion(): Promise<string | null> {
  const mpv = findExecutable("mpv")
  if (!mpv) return null
  try {
    const { stdout } = await execFile(mpv, ["--version"], { timeout: 3000, windowsHide: true })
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
  // macOS and Windows always have their desktop when someone is logged in.
  if (currentOs() !== "linux") return true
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
  /** Videos found in these folders (cached scans; a running first scan counts as 0). */
  localVideos?: (folders: string[]) => Promise<number>
  /** Which system's advice to give; defaults to this one. */
  os?: OsName
}

async function localVideos(folders: string[]): Promise<number> {
  const scans = await Promise.all(
    folders.map((folder) => getFolderScan(folder, { waitMs: 3000 }).catch(() => null)),
  )
  return scans.reduce((sum, scan) => sum + (scan?.files.length ?? 0), 0)
}

const realProbes: HealthProbes = {
  which,
  mpvVersion,
  streamServerUp,
  hasDisplay,
  localVideos,
  serverScriptExists: () => currentOs() === "linux" && fs.existsSync("/opt/stremio/server.js"),
}

/** Everything Nightscreen needs to play, in the order people should fix it. */
export async function runHealthCheck(probes: HealthProbes = realProbes): Promise<HealthReport> {
  const [store, sources, folders, mpv, hasStremio, hasNode, serverUp, hasCurl, hasInhibit] =
    await Promise.all([
      readStore(),
      activeSourceUrls(),
      activeFolderPaths(),
      probes.mpvVersion(),
      probes.which("stremio"),
      probes.which("node"),
      probes.streamServerUp(),
      probes.which("curl"),
      probes.which("systemd-inhibit"),
    ])

  const osName = probes.os ?? currentOs()
  // Only Linux plays through scripts/mpv-play.sh (curl) and systemd-inhibit;
  // elsewhere the server watches mpv itself and uses the system's own sleep control.
  const linux = osName === "linux"
  const checks: HealthCheck[] = []
  const mock = store.policy.mockLaunch
  const videos = folders.length > 0 ? await (probes.localVideos ?? localVideos)(folders) : 0
  // With only folders of your own files, Stremio's server isn't needed at all.
  const foldersOnly = sources.length === 0 && videos > 0

  if (mock) {
    checks.push({
      id: "mock",
      label: "Mock launches",
      status: "warn",
      detail: "Mock launches are on, so nothing actually plays.",
      fix: "Turn off Mock launches in Settings, under Developer.",
    })
  }

  checks.push(
    mpv
      ? { id: "mpv", label: "mpv player", status: "ok", detail: mpv }
      : {
          id: "mpv",
          label: "mpv player",
          status: mock ? "warn" : "fail",
          detail: `mpv isn't installed or isn't on PATH. Looked in: ${executableSearchPaths("mpv", { platform: osName === "windows" ? "win32" : osName === "mac" ? "darwin" : "linux" }).join(", ")}.`,
          fix: installHint("mpv", osName),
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
  } else if (foldersOnly) {
    checks.push({
      id: "stream-server",
      label: "Stremio streaming server",
      status: "warn",
      detail: "Not available. Your folders play without it; only addons need it.",
      fix: installHint("stremio", osName),
    })
  } else {
    checks.push({
      id: "stream-server",
      label: "Stremio streaming server",
      status: mock ? "warn" : "fail",
      detail: `Nothing answers at ${STREAM_SERVER}, and Stremio isn't installed to start it.`,
      fix: installHint("stremio", osName),
    })
  }

  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`
  const parts = [
    ...(sources.length > 0 ? [`${plural(sources.length, "addon")} turned on`] : []),
    ...(folders.length > 0
      ? [`${plural(folders.length, "folder")} with ${plural(videos, "video")}`]
      : []),
  ]
  checks.push(
    sources.length > 0 || videos > 0
      ? {
          id: "sources",
          label: "Stream sources",
          status: "ok",
          detail: `${parts.join(", ")}.`,
        }
      : folders.length > 0
        ? {
            id: "sources",
            label: "Stream sources",
            status: "fail",
            detail: "Your folders have no videos yet (or are still being scanned), and no addon is turned on.",
            fix: "Put video files in the folder, check its path under Stream sources, or turn on an addon.",
          }
        : {
            id: "sources",
            label: "Stream sources",
            status: "fail",
            detail: "No folders or stream addons are turned on, so no episode can be found.",
            fix: "Add a folder of your own files or an addon under Stream sources.",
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

  if (linux) checks.push(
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

  if (linux && store.policy.stayAwake && !hasInhibit) {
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
