import { spawn, type ChildProcess } from "child_process"
import fs from "fs"
import os from "os"
import path from "path"
import { accessPin, internalToken } from "@/lib/access"
import { logEvent } from "@/lib/log"
import { dataDir, scriptPath } from "@/lib/paths"
import { mpvCommand, mpvSocketPath } from "@/lib/mpv-ipc"
import {
  currentOs,
  findExecutable,
  isProcessRunning,
  killProcesses,
  macStremioApp,
} from "@/lib/platform"
import {
  DEFAULT_PREFS,
  currentPrefs,
  mpvLanguageArgs,
  type PlaybackPrefs,
} from "@/lib/playback-prefs"
import {
  STREAM_SERVER,
  fetchSeriesStreams,
  resolveFirstPlayable,
  streamLabel,
} from "@/lib/streams"
import type { MediaKind } from "@/lib/types"

const DIALOGUE_SUB_SCRIPT = scriptPath("mpv-prefer-dialogue-subs.lua")

const MPV_WRAPPER = scriptPath("mpv-play.sh")
/** Makes closing the player stop TV mode instead of starting the next episode. */
const CLOSE_SCRIPT = scriptPath("mpv-nightscreen-close.lua")

export type PlayResult = {
  ok: boolean
  mock: boolean
  detail: string
  /** True when the play was dropped because a newer action (Stop, Next) superseded it. */
  cancelled?: boolean
  playUrl?: string
  streamTitle?: string
}

/** Checked right before mpv starts; return false to drop a launch that is no longer wanted. */
export type LaunchGuard = () => boolean | Promise<boolean>

const CANCELLED_DETAIL = "Cancelled — a newer action replaced this episode"

export type PreparedStream = {
  key: string
  imdbId: string
  season: number
  episode: number
  playUrl: string
  label: string
  preparedAt: number
}

function sessionEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  if (!env.HOME) env.HOME = os.homedir()
  // Only a Linux service can start without the desktop session's variables.
  if (currentOs() !== "linux") return env
  const uid = typeof process.getuid === "function" ? process.getuid() : 1000
  const runtime = env.XDG_RUNTIME_DIR || `/run/user/${uid}`
  env.DISPLAY = env.DISPLAY || ":0"
  env.XDG_RUNTIME_DIR = runtime
  if (!env.WAYLAND_DISPLAY) {
    for (const name of ["wayland-1", "wayland-0"]) {
      try {
        fs.accessSync(`${runtime}/${name}`)
        env.WAYLAND_DISPLAY = name
        break
      } catch {
        // continue
      }
    }
  }
  if (!env.DBUS_SESSION_BUS_ADDRESS) {
    try {
      fs.accessSync(`${runtime}/bus`)
      env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${runtime}/bus`
    } catch {
      // optional
    }
  }
  return env
}

/** Port the mpv wrapper calls back on when an episode ends. */
function appPort(): string {
  return process.env.NIGHTSCREEN_PORT || process.env.PORT || "3847"
}

function runUser(command: string, args: string[]): void {
  const env: NodeJS.ProcessEnv = {
    ...sessionEnv(),
    NIGHTSCREEN_PORT: appPort(),
    // The mpv wrapper finds the internal token here (see access.ts).
    NIGHTSCREEN_DATA_DIR: dataDir(),
  }
  // Where mpv is, for scripts/mpv-play.sh when it isn't on the service's PATH.
  const mpvBin = findExecutable("mpv")
  if (mpvBin) env.NIGHTSCREEN_MPV_BIN = mpvBin
  let useSystemd = false
  if (currentOs() === "linux") {
    try {
      fs.accessSync(`${env.XDG_RUNTIME_DIR}/systemd/private`)
      useSystemd = true
    } catch {
      useSystemd = false
    }
  }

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
        // systemd-run starts a clean environment, so pass the callback port explicitly.
        `--setenv=NIGHTSCREEN_PORT=${env.NIGHTSCREEN_PORT}`,
        `--setenv=NIGHTSCREEN_DATA_DIR=${env.NIGHTSCREEN_DATA_DIR}`,
        ...(env.NIGHTSCREEN_MPV_BIN ? [`--setenv=NIGHTSCREEN_MPV_BIN=${env.NIGHTSCREEN_MPV_BIN}`] : []),
        command,
        ...args,
      ],
      { detached: true, stdio: "ignore", env },
    )
    child.unref()
    return
  }

  const child = spawn(command, args, { detached: true, stdio: "ignore", env, windowsHide: false })
  child.on("error", (err) => logEvent("play", "launch failed", { command, error: err.message }))
  child.unref()
}

async function ensureStreamingServer(): Promise<void> {
  try {
    const res = await fetch(`${STREAM_SERVER}/stats.json`, {
      cache: "no-store",
      signal: AbortSignal.timeout(1500),
    })
    if (res.ok || res.status === 200) return
  } catch {
    // need to start
  }

  const osName = currentOs()
  const macApp = osName === "mac" ? macStremioApp() : null
  const stremio = findExecutable("stremio")
  const node = osName === "linux" ? findExecutable("node") : null
  if (macApp) {
    // -g opens Stremio without bringing it to the front.
    runUser("open", ["-g", "-a", macApp])
  } else if (stremio) {
    runUser(stremio, [])
  } else if (node && fs.existsSync("/opt/stremio/server.js")) {
    runUser(node, ["/opt/stremio/server.js"])
  } else {
    throw new Error("Stremio streaming server is not running and could not be started")
  }

  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 500))
    try {
      const res = await fetch(`${STREAM_SERVER}/stats.json`, {
        cache: "no-store",
        signal: AbortSignal.timeout(1000),
      })
      if (res.ok || res.status === 200) return
    } catch {
      // retry
    }
  }
  throw new Error(`Timed out waiting for the Stremio streaming server at ${STREAM_SERVER}`)
}

/** The mpv this server started itself (macOS and Windows), while it runs. */
let ownPlayer: ChildProcess | null = null

/** True while an mpv started by Nightscreen (or anyone) is still open. */
export async function isPlayerRunning(): Promise<boolean> {
  if (ownPlayer && ownPlayer.exitCode === null && ownPlayer.signalCode === null) return true
  return isProcessRunning("mpv")
}

/** mpv's exit code for "stopped by Nightscreen": the wrapper reports nothing for it. */
const STOPPED_BY_APP = 4

/** Close mpv: politely over its control socket, then by force if it hangs on. */
export async function stopPlayer(): Promise<void> {
  try {
    await mpvCommand(["quit", STOPPED_BY_APP], 800)
  } catch {
    // Not listening (or already gone); fall through to the check below.
  }
  for (let i = 0; i < 10; i++) {
    if (!(await isPlayerRunning())) return
    await new Promise((r) => setTimeout(r, 100))
  }
  await killProcesses("mpv")
}

export function streamKey(imdbId: string, season: number, episode: number): string {
  return `${imdbId}:${season}:${episode}`
}

/** Resolve streams from configured addons + warm Stremio create (no mpv). */
export async function prepareTopStream(
  imdbId: string,
  season: number,
  episode: number,
  kind: MediaKind = "series",
): Promise<PreparedStream | null> {
  const streams = await fetchSeriesStreams(imdbId, season, episode, kind)
  if (streams.length === 0) {
    logEvent("play", "no streams", { imdbId, season, episode, kind })
    return null
  }
  await ensureStreamingServer()
  const resolved = await resolveFirstPlayable(streams, 6)
  if (!resolved) return null
  return {
    key: streamKey(imdbId, season, episode),
    imdbId,
    season,
    episode,
    playUrl: resolved.playUrl,
    label: streamLabel(resolved.stream),
    preparedAt: Date.now(),
  }
}

function launchMpv(
  mpvBin: string,
  playUrl: string,
  label: string,
  opts?: { notifyOnExit?: boolean; prefs?: PlaybackPrefs; startAtSec?: number },
): void {
  const mpvArgs = [
    "--fullscreen",
    "--force-window=yes",
    "--keep-open=no",
    "--idle=no",
    ...mpvLanguageArgs(opts?.prefs ?? DEFAULT_PREFS),
    ...(opts?.startAtSec && opts.startAtSec > 0
      ? [`--start=${Math.floor(opts.startAtSec)}`]
      : []),
    `--title=Nightscreen — ${label.slice(0, 80)}`,
    // Lets the panel and phone remote pause, seek and change volume.
    `--input-ipc-server=${mpvSocketPath()}`,
  ]
  if (fs.existsSync(DIALOGUE_SUB_SCRIPT)) {
    mpvArgs.push(`--script=${DIALOGUE_SUB_SCRIPT}`)
  }
  const notify = !!opts?.notifyOnExit
  // Linux runs mpv through scripts/mpv-play.sh (it outlives a server restart);
  // macOS and Windows have no bash to rely on, so the server watches mpv itself.
  const useWrapper =
    notify && currentOs() === "linux" && fs.existsSync(MPV_WRAPPER) && !!findExecutable("bash")
  const watchHere = notify && !useWrapper
  if ((useWrapper || watchHere) && fs.existsSync(CLOSE_SCRIPT)) {
    mpvArgs.push(`--script=${CLOSE_SCRIPT}`)
  }
  // "--" ends mpv's options, so a stream URL can never be read as an option
  // such as --script=... (which would run arbitrary code).
  mpvArgs.push("--", playUrl)

  if (useWrapper) {
    // The wrapper reads this token to report the end of an episode when a PIN is set.
    if (accessPin()) internalToken()
    runUser("bash", [MPV_WRAPPER, ...mpvArgs])
  } else if (watchHere) {
    launchWatched(mpvBin, mpvArgs)
  } else {
    runUser(mpvBin, mpvArgs)
  }
}

export type ExitReport =
  | { action: "ended" }
  | { action: "closed"; position: number; duration: number }

/**
 * What to tell Nightscreen when mpv exits, the same way scripts/mpv-play.sh
 * does: 0 is the end of the episode, 7 is closed by hand (with where it was,
 * from mpv-nightscreen-close.lua), and anything else needs no report.
 */
export function exitReport(code: number | null, closeFileText: string | null): ExitReport | null {
  if (code === 0) return { action: "ended" }
  if (code !== 7) return null
  const [pos, dur] = (closeFileText ?? "").trim().split(/\s+/)
  const whole = (value: string | undefined) => (value && /^-?\d+$/.test(value) ? Number(value) : -1)
  return { action: "closed", position: whole(pos), duration: whole(dur) }
}

async function reportExit(report: ExitReport): Promise<void> {
  const headers: Record<string, string> = { "Content-Type": "application/json" }
  // Lets the report through when a PIN is set.
  if (accessPin()) headers["X-Nightscreen-Token"] = internalToken()
  try {
    await fetch(`http://127.0.0.1:${appPort()}/api/tv`, {
      method: "POST",
      headers,
      body: JSON.stringify(report),
      signal: AbortSignal.timeout(8000),
    })
  } catch (err) {
    logEvent("play", "exit report failed", { error: err instanceof Error ? err.message : String(err) })
  }
}

/** Start mpv as this server's child and report how it ends (macOS, Windows). */
function launchWatched(mpvBin: string, mpvArgs: string[]): void {
  const closeFile = path.join(os.tmpdir(), `nightscreen-close-${process.pid}-${Date.now()}.txt`)
  const child = spawn(mpvBin, mpvArgs, {
    stdio: "ignore",
    windowsHide: false,
    env: { ...sessionEnv(), NIGHTSCREEN_CLOSE_FILE: closeFile },
  })
  ownPlayer = child
  child.on("error", (err) => {
    if (ownPlayer === child) ownPlayer = null
    logEvent("play", "mpv failed to start", { error: err.message })
  })
  child.on("exit", (code) => {
    if (ownPlayer === child) ownPlayer = null
    let text: string | null = null
    try {
      text = fs.readFileSync(closeFile, "utf8")
    } catch {
      text = null
    }
    fs.rm(closeFile, { force: true }, () => undefined)
    const report = exitReport(code, text)
    if (report) void reportExit(report)
  })
}

export function isSafePlayUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === "http:" || parsed.protocol === "https:"
  } catch {
    return false
  }
}

export async function launchPreparedStream(
  prepared: PreparedStream,
  opts?: { notifyOnExit?: boolean; shouldLaunch?: LaunchGuard; startAtSec?: number },
): Promise<PlayResult> {
  if (!isSafePlayUrl(prepared.playUrl)) {
    logEvent("play", "unsafe url rejected", { label: prepared.label })
    return {
      ok: false,
      mock: false,
      detail: "Stream URL isn't http(s), so it wasn't opened",
      streamTitle: prepared.label,
    }
  }
  const mpvBin = findExecutable("mpv")
  if (!mpvBin) {
    logEvent("play", "mpv missing", { label: prepared.label })
    return {
      ok: false,
      mock: false,
      detail: "`mpv` not found — install mpv to auto-play the top stream",
      streamTitle: prepared.label,
    }
  }
  // Resolving a stream can take a while; Stop or Next may have happened meanwhile.
  if (opts?.shouldLaunch && !(await opts.shouldLaunch())) {
    return { ok: false, mock: false, cancelled: true, detail: CANCELLED_DETAIL }
  }
  await stopPlayer()
  // Brief pause so the old window is gone before the next mpv starts.
  await new Promise((r) => setTimeout(r, 150))
  if (opts?.shouldLaunch && !(await opts.shouldLaunch())) {
    return { ok: false, mock: false, cancelled: true, detail: CANCELLED_DETAIL }
  }
  launchMpv(mpvBin, prepared.playUrl, prepared.label, {
    notifyOnExit: opts?.notifyOnExit ?? true,
    prefs: await currentPrefs(),
    startAtSec: opts?.startAtSec,
  })
  return {
    ok: true,
    mock: false,
    detail: `Playing top stream in mpv (subs on): ${prepared.label}`,
    playUrl: prepared.playUrl,
    streamTitle: prepared.label,
  }
}

export async function playTopStream(
  imdbId: string,
  season: number,
  episode: number,
  opts?: {
    mock?: boolean
    prepared?: PreparedStream | null
    notifyOnExit?: boolean
    kind?: MediaKind
    shouldLaunch?: LaunchGuard
    /** Start this many seconds in (resume). */
    startAtSec?: number
  },
): Promise<PlayResult> {
  const mock = opts?.mock ?? process.env.NIGHTSCREEN_MOCK === "1"
  const key = streamKey(imdbId, season, episode)

  if (mock) {
    if (opts?.shouldLaunch && !(await opts.shouldLaunch())) {
      return { ok: false, mock: true, cancelled: true, detail: CANCELLED_DETAIL }
    }
    return {
      ok: true,
      mock: true,
      detail: `Mock top stream: ${key}`,
      streamTitle: key,
    }
  }

  let prepared = opts?.prepared && opts.prepared.key === key ? opts.prepared : null
  // Fresh enough (45 min) — Stremio create URLs stay valid while the swarm is warm.
  if (prepared && Date.now() - prepared.preparedAt > 45 * 60_000) {
    prepared = null
  }

  if (!prepared) {
    prepared = await prepareTopStream(imdbId, season, episode, opts?.kind ?? "series")
  }
  if (!prepared) {
    logEvent("play", "nothing playable", { imdbId, season, episode, kind: opts?.kind ?? "series" })
    return {
      ok: false,
      mock: false,
      detail: "No playable streams from any addon for this episode",
    }
  }

  return launchPreparedStream(prepared, {
    notifyOnExit: opts?.notifyOnExit,
    shouldLaunch: opts?.shouldLaunch,
    startAtSec: opts?.startAtSec,
  })
}
