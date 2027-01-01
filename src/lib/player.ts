import { execFile as execFileCb, spawn, type ChildProcess } from "child_process"
import fs from "fs"
import os from "os"
import path from "path"
import { promisify } from "util"
import { internalToken } from "@/lib/access"
import { lookupAnimeIds, type AnimeIdsHints } from "@/lib/anime-ids"
import { getSkipTimes, mpvSkipArgs, type SkipTime } from "@/lib/aniskip"
import { isPlayableLocalFile } from "@/lib/local-library"
import { logEvent } from "@/lib/log"
import { dataDir, scriptPath } from "@/lib/paths"
import { mpvCommand, mpvSocketPath } from "@/lib/mpv-ipc"
import {
  currentOs,
  findExecutable,
  isPidAlive,
  killProcessTree,
  listDisplays,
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
  findLocalStream,
  resolveFirstPlayable,
  streamLabel,
} from "@/lib/streams"
import { storedOpenOn } from "@/lib/displays"
import { readStore } from "@/lib/store"
import type { Display, MediaKind, SkipIntroMode, SkipRange } from "@/lib/types"
import { engineOf, forgetEngines, isDead, pinPlaying, serverLooksBusy } from "@/lib/stream-engines"
import { playbackTarget, recordBrowserLaunch } from "@/lib/browser-playback"

const DIALOGUE_SUB_SCRIPT = scriptPath("mpv-prefer-dialogue-subs.lua")

const MPV_WRAPPER = scriptPath("mpv-play.sh")
/** Makes closing the player stop TV mode instead of starting the next episode. */
const CLOSE_SCRIPT = scriptPath("mpv-nightscreen-close.lua")

const execFile = promisify(execFileCb)

/**
 * The systemd user unit Nightscreen's mpv runs in on Linux. A fixed name lets
 * the server check for and stop its own player, and only its own: other mpv
 * windows on the computer are left alone.
 */
export const MPV_UNIT = "nightscreen-mpv"

export type PlayResult = {
  ok: boolean
  mock: boolean
  detail: string
  /** True when the play was dropped because a newer action (Stop, Next) superseded it. */
  cancelled?: boolean
  playUrl?: string
  streamTitle?: string
  /** Openings, endings and recaps mpv was told to skip (or offer to skip). */
  skips?: SkipRange[]
  /**
   * Nothing played because Stremio's streaming server kept timing out, not
   * because this episode has no stream: worth trying again after a wait.
   */
  serverBusy?: boolean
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
  /**
   * True only when playUrl is a file a folder source scan found (set by
   * prepareTopStream, never from addon data): a local path instead of a URL.
   */
  local?: boolean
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

type RunOptions = {
  /** Run under this systemd user unit name (Linux with systemd). */
  unit?: string
  /** More variables for the program, passed through systemd-run too. */
  extraEnv?: Record<string, string>
  /**
   * With `unit`: asked before trying again when systemd-run fails (the name
   * can still be taken by the previous player shutting down).
   */
  retryIf?: LaunchGuard
}

/**
 * Arguments for systemd-run. It starts programs with a clean environment, so
 * everything the program needs is passed with --setenv.
 */
export function systemdRunArgs(
  env: Record<string, string | undefined>,
  command: string,
  args: string[],
  opts: RunOptions = {},
): string[] {
  const names = [
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "XDG_RUNTIME_DIR",
    "DBUS_SESSION_BUS_ADDRESS",
    "NIGHTSCREEN_PORT",
    "NIGHTSCREEN_DATA_DIR",
    "NIGHTSCREEN_MPV_BIN",
    ...Object.keys(opts.extraEnv ?? {}),
  ]
  return [
    "--user",
    "--collect",
    "--quiet",
    ...(opts.unit ? [`--unit=${opts.unit}`] : []),
    `--working-directory=${env.HOME || os.homedir()}`,
    ...names.filter((name) => env[name]).map((name) => `--setenv=${name}=${env[name]}`),
    command,
    ...args,
  ]
}

/**
 * Start a program in the desktop session. Returns the child when this server
 * started it directly, or null when systemd-run did (the unit is then the
 * handle, see MPV_UNIT).
 */
function runUser(command: string, args: string[], opts: RunOptions = {}): ChildProcess | null {
  const env: NodeJS.ProcessEnv = {
    ...sessionEnv(),
    NIGHTSCREEN_PORT: appPort(),
    // The mpv wrapper finds the internal token here (see access.ts).
    NIGHTSCREEN_DATA_DIR: dataDir(),
    ...opts.extraEnv,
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
    const start = (mayRetry: boolean) => {
      const child = spawn("systemd-run", systemdRunArgs(env, command, args, opts), {
        detached: true,
        stdio: "ignore",
        env,
      })
      child.on("error", (err) => logEvent("play", "launch failed", { command, error: err.message }))
      child.on("exit", (code) => {
        if (!code) return
        logEvent("play", "systemd-run failed", { command, code, unit: opts.unit })
        if (!mayRetry || !opts.unit || !opts.retryIf) return
        const unit = `${opts.unit}.service`
        void (async () => {
          await systemctlUser(["stop", unit])
          await systemctlUser(["reset-failed", unit])
          // Stop or Next may have landed meanwhile.
          if (await opts.retryIf!()) start(false)
        })().catch((err) => logEvent("play", "launch retry failed", { error: String(err) }))
      })
      child.unref()
    }
    start(true)
    return null
  }

  const child = spawn(command, args, { detached: true, stdio: "ignore", env, windowsHide: false })
  child.on("error", (err) => logEvent("play", "launch failed", { command, error: err.message }))
  child.unref()
  return child
}

/**
 * Heap for the streaming server when Nightscreen starts it:
 * NIGHTSCREEN_STREAM_SERVER_HEAP_MB, or half this computer's memory, between
 * 2 and 4 GB. Any NODE_OPTIONS already set are kept.
 */
export function streamServerNodeOptions(
  env: Record<string, string | undefined> = process.env,
  totalBytes: number = os.totalmem(),
): string {
  const asked = Number.parseInt(env.NIGHTSCREEN_STREAM_SERVER_HEAP_MB ?? "", 10)
  const half = Math.floor(totalBytes / 2 / 1024 / 1024)
  const mb = Number.isFinite(asked) && asked >= 256 ? Math.min(asked, 65536) : Math.max(2048, Math.min(4096, half))
  const existing = (env.NODE_OPTIONS ?? "").replace(/--max-old-space-size=\S+/g, "").trim()
  return [existing, `--max-old-space-size=${mb}`].filter(Boolean).join(" ")
}

/** Whether Stremio's streaming server answers right now. */
export async function streamServerUp(timeoutMs = 1500): Promise<boolean> {
  try {
    const res = await fetch(`${STREAM_SERVER}/stats.json`, {
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    })
    return res.ok
  } catch {
    return false
  }
}

export async function ensureStreamingServer(): Promise<void> {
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
  // The server is a Node program that keeps torrents in memory; Node's default
  // heap limit (about 2 GB on the Node Stremio ships) is what it crashes into.
  const extraEnv = { NODE_OPTIONS: streamServerNodeOptions() }
  // Whatever the old server had loaded is gone with it.
  forgetEngines()
  if (macApp) {
    // -g opens Stremio without bringing it to the front.
    runUser("open", ["-g", "-a", macApp])
  } else if (stremio) {
    runUser(stremio, [], { extraEnv })
  } else if (node && fs.existsSync("/opt/stremio/server.js")) {
    runUser(node, ["/opt/stremio/server.js"], { extraEnv })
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

/**
 * The mpv (or mpv wrapper) this server started itself, while it runs. Kept on
 * globalThis because the production build bundles this module more than once.
 */
type OwnPlayer = { child: ChildProcess; detached: boolean }
const globalForPlayer = globalThis as typeof globalThis & { __nightscreenPlayer?: OwnPlayer | null }

function ownPlayer(): OwnPlayer | null {
  const own = globalForPlayer.__nightscreenPlayer
  if (own && own.child.exitCode === null && own.child.signalCode === null && isPidAlive(own.child.pid)) {
    return own
  }
  return null
}

function trackPlayer(child: ChildProcess | null, detached: boolean) {
  if (!child) return
  globalForPlayer.__nightscreenPlayer = { child, detached }
  const forget = () => {
    if (globalForPlayer.__nightscreenPlayer?.child === child) globalForPlayer.__nightscreenPlayer = null
  }
  child.on("exit", forget)
  child.on("error", forget)
}

async function systemctlUser(args: string[]): Promise<boolean> {
  if (currentOs() !== "linux") return false
  try {
    await execFile("systemctl", ["--user", ...args], { env: sessionEnv(), timeout: 5000 })
    return true
  } catch {
    return false
  }
}

/** mpv's own pid, asked over its control socket (null: nothing listening). */
async function mpvPid(): Promise<number | null> {
  try {
    const pid = await mpvCommand(["get_property", "pid"], 500)
    return typeof pid === "number" && pid > 0 ? pid : null
  } catch {
    return null
  }
}

/**
 * True while Nightscreen's mpv is still open: the one this server started, the
 * systemd unit on Linux (it outlives a server restart), or whatever answers on
 * Nightscreen's own control socket. Another mpv window doesn't count.
 */
export async function isPlayerRunning(): Promise<boolean> {
  if (ownPlayer()) return true
  if (await systemctlUser(["is-active", "--quiet", `${MPV_UNIT}.service`])) return true
  return (await mpvPid()) !== null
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
    if (!(await isPlayerRunning())) break
    await new Promise((r) => setTimeout(r, 100))
  }
  if (await isPlayerRunning()) await forceStopPlayer()
  // A unit that ended badly stays listed as failed, and systemd-run won't
  // reuse its name until it's cleared.
  await systemctlUser(["reset-failed", `${MPV_UNIT}.service`])
}

/** Stop Nightscreen's own mpv by force, and no other. */
async function forceStopPlayer(): Promise<void> {
  const pid = await mpvPid()
  const own = ownPlayer()
  if (own) await killProcessTree(own.child.pid, own.detached)
  await systemctlUser(["stop", `${MPV_UNIT}.service`])
  // Still answering on Nightscreen's socket (started before a restart, without systemd).
  if (pid !== null) await killProcessTree(pid, false)
}

/**
 * Longest a launch waits for skip times. The lookup runs while the stream
 * resolves, so it is usually done by then; a slow AniSkip or id list never
 * holds the episode back longer than this, it just plays without skips.
 */
export const SKIP_LOOKUP_CAP_MS = 3000

/**
 * Opening, ending and recap times for a series episode: its MyAnimeList id
 * (anime-ids.ts), then AniSkip. Resolves to [] when either is unknown, on any
 * error, or after `capMs` (the lookup carries on in the background and is
 * cached for next time). Never rejects.
 */
export function findSkipTimes(
  imdbId: string,
  season: number,
  episode: number,
  hints?: AnimeIdsHints,
  capMs = SKIP_LOOKUP_CAP_MS,
): Promise<SkipTime[]> {
  const lookup = (async () => {
    const ids = await lookupAnimeIds(imdbId, season, episode, hints)
    if (!ids?.malId) return []
    return getSkipTimes(ids.malId, ids.episodeInEntry ?? episode)
  })().catch(() => [] as SkipTime[])
  let timer: ReturnType<typeof setTimeout> | undefined
  const cap = new Promise<SkipTime[]>((resolve) => {
    timer = setTimeout(() => {
      logEvent("play", "skip times took too long; playing without them", { imdbId, season, episode })
      resolve([])
    }, capMs)
  })
  return Promise.race([lookup, cap]).finally(() => clearTimeout(timer))
}

/** Skip lookup handed from playTopStream to the launch. */
export type SkipLookup = { mode: SkipIntroMode; times: Promise<SkipTime[]> }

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
  // Your own files first: instant, free, and no streaming server needed.
  const local = await findLocalStream(imdbId, season, episode, kind).catch((err: unknown) => {
    logEvent("play", "local lookup failed", { error: err instanceof Error ? err.message : String(err) })
    return null
  })
  if (local) {
    return {
      key: streamKey(imdbId, season, episode),
      imdbId,
      season,
      episode,
      playUrl: local.path,
      label: local.label,
      preparedAt: Date.now(),
      local: true,
    }
  }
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
  opts?: {
    notifyOnExit?: boolean
    prefs?: PlaybackPrefs
    startAtSec?: number
    launchId?: string
    shouldLaunch?: LaunchGuard
    /** More mpv options (skip script), added before the "--" separator. */
    extraArgs?: string[]
  },
): void {
  pinPlaying(STREAM_SERVER, playUrl)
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
  // After mpvLanguageArgs' --script-opts=, which these append to (they use
  // --script-opts-append, so the subtitle script keeps its options).
  mpvArgs.push(...(opts?.extraArgs ?? []))
  // "--" ends mpv's options, so a stream URL can never be read as an option
  // such as --script=... (which would run arbitrary code).
  mpvArgs.push("--", playUrl)

  const launchId = cleanLaunchId(opts?.launchId)
  // Sent back with the exit report, so a report from an older mpv is ignored.
  const extraEnv = launchId ? { NIGHTSCREEN_LAUNCH_ID: launchId } : undefined
  const run: RunOptions = { unit: MPV_UNIT, extraEnv, retryIf: opts?.shouldLaunch ?? (() => true) }
  if (useWrapper) {
    // The wrapper reads this token to report the end of an episode.
    internalToken()
    trackPlayer(runUser("bash", [MPV_WRAPPER, ...mpvArgs], run), true)
  } else if (watchHere) {
    launchWatched(mpvBin, mpvArgs, launchId)
  } else {
    trackPlayer(runUser(mpvBin, mpvArgs, run), true)
  }
}

/**
 * mpv screen flags when `openOn` names a currently connected display.
 * Otherwise no flags, so mpv picks the screen itself. Never throws.
 */
export function mpvScreenArgs(openOn: string | null, displays: Display[]): string[] {
  if (!openOn) return []
  if (!displays.some((display) => display.id === openOn)) return []
  return [`--screen-name=${openOn}`, `--fs-screen-name=${openOn}`]
}

/** Screen flags for this launch. A store or enumeration failure yields automatic. */
export async function currentMpvScreenArgs(): Promise<string[]> {
  try {
    const openOn = storedOpenOn((await readStore()).policy.openOn)
    if (!openOn) return []
    return mpvScreenArgs(openOn, await listDisplays())
  } catch {
    return []
  }
}

/** Launch ids are short tokens; anything else is dropped rather than passed on. */
export function cleanLaunchId(value: unknown): string | undefined {
  return typeof value === "string" && /^[A-Za-z0-9-]{1,64}$/.test(value) ? value : undefined
}

export type ExitReport = (
  | { action: "ended" }
  | { action: "failed"; code: number }
  | { action: "closed"; position: number; duration: number }
) & { launchId?: string }

/**
 * Exit codes that mean mpv was stopped from outside (by Nightscreen, the
 * session ending or a signal): nothing to report. 4 is mpv's own "quit by
 * signal or by the app"; 129, 130, 137 and 143 are SIGHUP, SIGINT, SIGKILL
 * and SIGTERM as a shell reports them.
 */
const STOPPED_CODES = new Set([STOPPED_BY_APP, 129, 130, 137, 143])

/**
 * What to tell Nightscreen when mpv exits, the same way scripts/mpv-play.sh
 * does: 0 is the end of the episode, 7 is closed by hand (with where it was,
 * from mpv-nightscreen-close.lua), and any other code is a failure, such as
 * 2 for a stream mpv couldn't open, so the next episode starts right away.
 */
export function exitReport(
  code: number | null,
  closeFileText: string | null,
  launchId?: string,
): ExitReport | null {
  const id = cleanLaunchId(launchId)
  const tag = id ? { launchId: id } : {}
  if (code === null || STOPPED_CODES.has(code)) return null
  if (code === 0) return { action: "ended", ...tag }
  if (code !== 7) return { action: "failed", code, ...tag }
  const [pos, dur] = (closeFileText ?? "").trim().split(/\s+/)
  const whole = (value: string | undefined) => (value && /^-?\d+$/.test(value) ? Number(value) : -1)
  return { action: "closed", position: whole(pos), duration: whole(dur), ...tag }
}

async function reportExit(report: ExitReport): Promise<void> {
  const headers: Record<string, string> = { "Content-Type": "application/json" }
  // Lets the report through when Wi-Fi access is on.
  headers["X-Nightscreen-Token"] = internalToken()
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
function launchWatched(mpvBin: string, mpvArgs: string[], launchId?: string): void {
  const closeFile = path.join(os.tmpdir(), `nightscreen-close-${process.pid}-${Date.now()}.txt`)
  const child = spawn(mpvBin, mpvArgs, {
    stdio: "ignore",
    windowsHide: false,
    env: { ...sessionEnv(), NIGHTSCREEN_CLOSE_FILE: closeFile },
  })
  trackPlayer(child, false)
  child.on("error", (err) => {
    logEvent("play", "mpv failed to start", { error: err.message })
    // Nothing will play, so let Nightscreen move on instead of waiting.
    void reportExit({ action: "failed", code: -1, ...(launchId ? { launchId } : {}) })
  })
  child.on("exit", (code) => {
    let text: string | null = null
    try {
      text = fs.readFileSync(closeFile, "utf8")
    } catch {
      text = null
    }
    fs.rm(closeFile, { force: true }, () => undefined)
    const report = exitReport(code, text, launchId)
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
  opts?: {
    notifyOnExit?: boolean
    shouldLaunch?: LaunchGuard
    startAtSec?: number
    /** Tags this launch, so exit reports from an older mpv can be told apart. */
    launchId?: string
    /** Skip times being looked up for this episode (see findSkipTimes). */
    skips?: SkipLookup
  },
): Promise<PlayResult> {
  // A local path only with the flag a folder scan sets; addon data stays http(s).
  const safe = prepared.local
    ? isPlayableLocalFile(prepared.playUrl)
    : isSafePlayUrl(prepared.playUrl)
  if (!safe) {
    logEvent("play", "unsafe url rejected", { label: prepared.label })
    return {
      ok: false,
      mock: false,
      detail: prepared.local
        ? "That file is gone or isn't a video, so it wasn't opened"
        : "Stream URL isn't http(s), so it wasn't opened",
      streamTitle: prepared.label,
    }
  }
  const forBrowser = playbackTarget() === "browser"
  const mpvBin = forBrowser ? "browser" : findExecutable("mpv")
  if (!mpvBin) {
    logEvent("play", "mpv missing", { label: prepared.label })
    return {
      ok: false,
      mock: false,
      detail: "`mpv` not found — install mpv to auto-play the top stream",
      streamTitle: prepared.label,
    }
  }
  // Skip times (capped, see findSkipTimes), while the old episode still plays.
  const skipTimes = opts?.skips ? await opts.skips.times.catch(() => []) : []
  const skipArgs = opts?.skips ? mpvSkipArgs(skipTimes, opts.skips.mode) : []
  // Resolving a stream can take a while; Stop or Next may have happened meanwhile.
  if (opts?.shouldLaunch && !(await opts.shouldLaunch())) {
    return { ok: false, mock: false, cancelled: true, detail: CANCELLED_DETAIL }
  }
  if (!forBrowser) {
    await stopPlayer()
    // Brief pause so the old window is gone before the next mpv starts.
    await new Promise((r) => setTimeout(r, 150))
  } else if (await isPlayerRunning()) {
    await stopPlayer()
  }
  // Read before the last check: nothing may be awaited between that check and
  // starting mpv, or a Stop in between would be missed.
  const prefs = await currentPrefs()
  const screenArgs = await currentMpvScreenArgs()
  if (opts?.shouldLaunch && !(await opts.shouldLaunch())) {
    return { ok: false, mock: false, cancelled: true, detail: CANCELLED_DETAIL }
  }
  if (forBrowser) {
    const launchId = cleanLaunchId(opts?.launchId)
    if (!launchId) {
      return { ok: false, mock: false, detail: "Browser playback needs a launch id", streamTitle: prepared.label }
    }
    pinPlaying(STREAM_SERVER, prepared.local ? null : prepared.playUrl)
    recordBrowserLaunch({
      launchId,
      playUrl: prepared.playUrl,
      local: prepared.local,
      startAtSec: opts?.startAtSec,
    })
    return {
      ok: true,
      mock: false,
      detail: `Ready for the browser: ${prepared.label}`,
      playUrl: prepared.playUrl,
      streamTitle: prepared.label,
      ...(skipTimes.length > 0
        ? { skips: skipTimes.map(({ kind, start, end }) => ({ kind, start, end })) }
        : {}),
    }
  }
  launchMpv(mpvBin, prepared.playUrl, prepared.label, {
    notifyOnExit: opts?.notifyOnExit ?? true,
    prefs,
    startAtSec: opts?.startAtSec,
    launchId: opts?.launchId,
    shouldLaunch: opts?.shouldLaunch,
    extraArgs: [...skipArgs, ...screenArgs],
  })
  const mpvLaunchId = cleanLaunchId(opts?.launchId)
  if (mpvLaunchId) {
    recordBrowserLaunch({
      launchId: mpvLaunchId,
      playUrl: prepared.playUrl,
      local: prepared.local,
      startAtSec: opts?.startAtSec,
    })
  }
  return {
    ok: true,
    mock: false,
    detail: `Playing top stream in mpv (subs on): ${prepared.label}`,
    playUrl: prepared.playUrl,
    streamTitle: prepared.label,
    // Only when mpv got the skip script: the remote's Skip key talks to it.
    ...(skipArgs.length > 0
      ? { skips: skipTimes.map(({ kind, start, end }) => ({ kind, start, end })) }
      : {}),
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
    /** Tags this launch, so exit reports from an older mpv can be told apart. */
    launchId?: string
    /** Skip openings, endings and recaps (series only; "off" or missing: don't look). */
    skipIntros?: SkipIntroMode
    /** What the caller knows that saves the id lookup a request. */
    skipHints?: AnimeIdsHints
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

  // Looked up while the stream resolves, so it rarely adds any wait.
  const kind = opts?.kind ?? "series"
  const skipMode = opts?.skipIntros ?? "off"
  const skips: SkipLookup | undefined =
    skipMode !== "off" && kind === "series"
      ? { mode: skipMode, times: findSkipTimes(imdbId, season, episode, opts?.skipHints) }
      : undefined

  let prepared = opts?.prepared && opts.prepared.key === key ? opts.prepared : null
  // Fresh enough (45 min) — Stremio create URLs stay valid while the swarm is warm.
  if (prepared && Date.now() - prepared.preparedAt > 45 * 60_000) {
    prepared = null
  }
  // Prepared from a torrent that has stalled since: find another.
  if (prepared && isDead(engineOf(STREAM_SERVER, prepared.playUrl))) {
    prepared = null
  }

  if (!prepared) {
    prepared = await prepareTopStream(imdbId, season, episode, kind)
  }
  if (!prepared && serverLooksBusy()) {
    logEvent("play", "streaming server too busy to open a stream", { imdbId, season, episode, kind })
    return {
      ok: false,
      mock: false,
      serverBusy: true,
      detail: "Stremio's streaming server is taking too long to open torrents",
    }
  }
  if (!prepared) {
    logEvent("play", "nothing playable", { imdbId, season, episode, kind })
    return {
      ok: false,
      mock: false,
      detail: "No file in your folders and no playable stream from any addon for this episode",
    }
  }

  return launchPreparedStream(prepared, {
    notifyOnExit: opts?.notifyOnExit,
    shouldLaunch: opts?.shouldLaunch,
    startAtSec: opts?.startAtSec,
    launchId: opts?.launchId,
    skips,
  })
}
