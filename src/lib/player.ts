import { spawn } from "child_process"
import { promisify } from "util"
import { execFile as execFileCb } from "child_process"
import fs from "fs"
import os from "os"
import { accessPin, internalToken } from "@/lib/access"
import { logEvent } from "@/lib/log"
import { dataDir, scriptPath } from "@/lib/paths"
import { mpvSocketPath } from "@/lib/mpv-ipc"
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

const execFile = promisify(execFileCb)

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
  if (!env.HOME) env.HOME = os.homedir()
  return env
}

async function commandExists(bin: string): Promise<boolean> {
  try {
    await execFile("which", [bin])
    return true
  } catch {
    return false
  }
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
  let useSystemd = false
  try {
    fs.accessSync(`${env.XDG_RUNTIME_DIR}/systemd/private`)
    useSystemd = true
  } catch {
    useSystemd = false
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
        command,
        ...args,
      ],
      { detached: true, stdio: "ignore", env },
    )
    child.unref()
    return
  }

  const child = spawn(command, args, { detached: true, stdio: "ignore", env })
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

  if (await commandExists("stremio")) {
    runUser("stremio", [])
  } else if (fs.existsSync("/opt/stremio/server.js") && (await commandExists("node"))) {
    runUser("node", ["/opt/stremio/server.js"])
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

/** True while an mpv started by Nightscreen (or anyone) is still open. */
export async function isPlayerRunning(): Promise<boolean> {
  try {
    await execFile("pgrep", ["-x", "mpv"])
    return true
  } catch {
    return false
  }
}

async function stopPreviousPlayer(): Promise<void> {
  try {
    await execFile("pkill", ["-x", "mpv"])
  } catch {
    // none running
  }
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
  const useWrapper = !!opts?.notifyOnExit && fs.existsSync(MPV_WRAPPER)
  if (useWrapper && fs.existsSync(CLOSE_SCRIPT)) {
    mpvArgs.push(`--script=${CLOSE_SCRIPT}`)
  }
  // "--" ends mpv's options, so a stream URL can never be read as an option
  // such as --script=... (which would run arbitrary code).
  mpvArgs.push("--", playUrl)

  if (useWrapper) {
    // The wrapper reads this token to report the end of an episode when a PIN is set.
    if (accessPin()) internalToken()
    runUser("bash", [MPV_WRAPPER, ...mpvArgs])
  } else {
    runUser("mpv", mpvArgs)
  }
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
  if (!(await commandExists("mpv"))) {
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
  await stopPreviousPlayer()
  // Brief pause so pkill settles before the next mpv starts.
  await new Promise((r) => setTimeout(r, 150))
  if (opts?.shouldLaunch && !(await opts.shouldLaunch())) {
    return { ok: false, mock: false, cancelled: true, detail: CANCELLED_DETAIL }
  }
  launchMpv(prepared.playUrl, prepared.label, {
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
