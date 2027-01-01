import { execFile, spawn } from "child_process"
import { randomBytes, timingSafeEqual } from "crypto"
import fs from "fs"
import os from "os"
import path from "path"
import { promisify } from "util"
import { appRoot, dataPath } from "@/lib/paths"
import { hostnameFromHeader } from "@/lib/lan"
import type { LocalApiError, LocalApiErrorCode } from "@/lib/local-api-contract"
import {
  SETUP_TOKEN_HEADER,
  type ActionResponse,
  type SetupOs,
  type SetupStatus,
  type TailscaleInstallResponse,
  type TailscaleState,
} from "@/lib/setup-contract"

const execFileAsync = promisify(execFile)

export const STREAM_URL = process.env.NIGHTSCREEN_STREAM_SERVER || "http://127.0.0.1:11470"
const STREMIO_SERVER_URL = "https://dl.strem.io/server/v4.25.3/desktop/server.js"
const HOSTED_ORIGIN = "https://nightscreen.wherekevin.is"

export function setupOs(platform: NodeJS.Platform = process.platform): SetupOs {
  if (platform === "darwin") return "macos"
  if (platform === "win32") return "windows"
  return "linux"
}

export function setupError(
  code: LocalApiErrorCode,
  message: string,
  status: number,
  extra: Pick<LocalApiError["error"], "retryAfterSeconds" | "details"> = {},
): Response {
  const headers: HeadersInit = extra.retryAfterSeconds ? { "Retry-After": String(extra.retryAfterSeconds) } : {}
  return Response.json({ error: { code, message, ...extra } }, { status, headers })
}

// --- Localhost and CORS ------------------------------------------------------

export function isLoopbackHost(header: string | null): boolean {
  const host = hostnameFromHeader(header)
  return host === "localhost" || host === "127.0.0.1" || host === "::1"
}

const ALLOWED_ORIGINS = [HOSTED_ORIGIN, "http://localhost:3000", "http://127.0.0.1:3000"]
const CORS_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]
export const CORS_HEADERS = ["Content-Type", SETUP_TOKEN_HEADER, "X-Nightscreen-API-Version", "Idempotency-Key"]

export function allowedSetupOrigin(origin: string | null): string | null {
  return origin && ALLOWED_ORIGINS.includes(origin) ? origin : null
}

function corsHeaders(request: Request): Headers {
  const headers = new Headers()
  const origin = allowedSetupOrigin(request.headers.get("origin"))
  if (!origin) return headers
  headers.set("Access-Control-Allow-Origin", origin)
  headers.set("Vary", "Origin")
  headers.set("Access-Control-Allow-Methods", CORS_METHODS.join(", "))
  headers.set("Access-Control-Allow-Headers", CORS_HEADERS.join(", "))
  headers.set(
    "Access-Control-Expose-Headers",
    "Content-Disposition, Retry-After, X-Nightscreen-API-Version, Idempotency-Replayed",
  )
  if (request.headers.get("access-control-request-private-network") === "true") {
    headers.set("Access-Control-Allow-Private-Network", "true")
  }
  return headers
}

export function withCors(request: Request, response: Response): Response {
  const extra = corsHeaders(request)
  extra.forEach((value, key) => response.headers.set(key, value))
  return response
}

/**
 * Setup endpoints only answer when the request names this computer as
 * localhost. A LAN or Tailscale client uses another host name, so it is refused.
 */
export function rejectNonLocal(request: Request): Response | null {
  if (!isLoopbackHost(request.headers.get("host"))) {
    return setupError("localhost_only", "Setup is only available on this computer.", 403)
  }
  const origin = request.headers.get("origin")
  if (origin && !allowedSetupOrigin(origin) && !sameOrigin(request, origin)) {
    return setupError("origin_not_allowed", "This site may not use Nightscreen setup.", 403)
  }
  return null
}

function sameOrigin(request: Request, origin: string): boolean {
  try {
    return new URL(origin).host === request.headers.get("host")
  } catch {
    return false
  }
}

export function hostedOrigin(request: Request): string | null {
  const origin = allowedSetupOrigin(request.headers.get("origin"))
  return origin && !sameOrigin(request, origin) ? origin : null
}

/**
 * The landing page deployed before the hosted site reads setup status with no
 * token (contract section 3). That read keeps its PIN check.
 */
export function isLegacySetupRead(request: Request): boolean {
  return (
    request.method === "GET" &&
    new URL(request.url).pathname === "/api/setup/status" &&
    !request.headers.has(SETUP_TOKEN_HEADER) &&
    !request.headers.has("x-nightscreen-api-version")
  )
}

// --- Pairing token -----------------------------------------------------------

const TOKEN_FILE = () => dataPath(".setup-token")

export function writePrivateFile(file: string, text: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, text, { mode: 0o600 })
  fs.renameSync(tmp, file)
}

export function rotatePairingToken(): string {
  const token = randomBytes(24).toString("hex")
  writePrivateFile(TOKEN_FILE(), token + "\n")
  return token
}

export function pairingToken(): string {
  try {
    const existing = fs.readFileSync(TOKEN_FILE(), "utf8").trim()
    if (/^[a-f0-9]{32,}$/.test(existing)) return existing
  } catch {
    // create below
  }
  return rotatePairingToken()
}

export function tokensMatch(given: string, expected: string): boolean {
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** Mutating setup calls need the pairing token. */
export function rejectMissingToken(request: Request): Response | null {
  const given = request.headers.get(SETUP_TOKEN_HEADER)?.trim() ?? ""
  if (!given || !tokensMatch(given, pairingToken())) {
    return setupError("pairing_required", "Send the pairing token from setup in the X-Nightscreen-Setup-Token header.", 401)
  }
  return null
}

// --- Stremio streaming server ------------------------------------------------

export async function streamStatus(): Promise<SetupStatus["stremio"]> {
  const url = STREAM_URL
  try {
    const res = await fetch(url.replace(/\/$/, "") + "/stats.json", {
      cache: "no-store",
      headers: { Origin: HOSTED_ORIGIN },
      signal: AbortSignal.timeout(1500),
    })
    const cors = res.headers.has("access-control-allow-origin")
    return { running: res.ok, url, cors: res.ok && cors }
  } catch {
    return { running: false, url, cors: false }
  }
}

function dataHome(): string {
  if (process.platform === "win32") {
    return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "Nightscreen")
  }
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "Nightscreen")
  }
  return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), "nightscreen")
}

function serverDir(): string {
  return path.join(dataHome(), "stremio-server")
}

function pidFile(): string {
  return path.join(serverDir(), "server.pid")
}

async function dockerReady(): Promise<boolean> {
  try {
    await execFileAsync("docker", ["info"], { timeout: 8000 })
    return true
  } catch {
    return false
  }
}

async function run(cmd: string, args: string[], timeout = 120000): Promise<{ ok: boolean; log: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, { timeout, maxBuffer: 4 * 1024 * 1024 })
    return { ok: true, log: (stdout + stderr).trim() }
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string }
    return { ok: false, log: [e.stdout, e.stderr, e.message].filter(Boolean).join("\n").trim() }
  }
}

async function downloadServer(js: string): Promise<string> {
  if (fs.existsSync(/*turbopackIgnore: true*/ js) && fs.statSync(/*turbopackIgnore: true*/ js).size > 0) return ""
  fs.mkdirSync(path.dirname(js), { recursive: true })
  const res = await fetch(STREMIO_SERVER_URL, { signal: AbortSignal.timeout(120000) })
  if (!res.ok) throw new Error("Couldn't download Stremio's streaming server (" + res.status + ")")
  fs.writeFileSync(js, Buffer.from(await res.arrayBuffer()))
  return "downloaded " + STREMIO_SERVER_URL
}

async function startStream(): Promise<string> {
  const lines: string[] = []
  if (await dockerReady()) {
    const listed = await run("docker", ["ps", "-a", "--format", "{{.Names}}"])
    if (listed.log.split(/\s+/).includes("nightscreen-stremio")) {
      const started = await run("docker", ["start", "nightscreen-stremio"])
      lines.push(started.log || "started container nightscreen-stremio")
    } else {
      const started = await run("docker", [
        "run", "-d", "--name", "nightscreen-stremio", "--restart", "unless-stopped",
        "-e", "NO_CORS=1", "-p", "127.0.0.1:11470:11470", "stremio/server:latest",
      ])
      lines.push(started.log || "created container nightscreen-stremio")
      if (!started.ok) throw new Error(lines.join("\n"))
    }
    return lines.join("\n")
  }
  const dir = serverDir()
  const js = path.join(dir, "server.js")
  const downloaded = await downloadServer(js)
  if (downloaded) lines.push(downloaded)
  fs.mkdirSync(dir, { recursive: true })
  const log = fs.openSync(path.join(dir, "server.log"), "a")
  const child = spawn(process.execPath, [js], {
    cwd: dir,
    detached: true,
    stdio: ["ignore", log, log],
    env: { ...process.env, NO_CORS: "1", APP_PATH: path.join(dir, "data") },
    windowsHide: true,
  })
  child.unref()
  if (child.pid) fs.writeFileSync(pidFile(), String(child.pid))
  lines.push("started standalone server with NO_CORS=1")
  return lines.join("\n")
}

async function stopStream(): Promise<string> {
  const lines: string[] = []
  if (await dockerReady()) {
    const stopped = await run("docker", ["stop", "nightscreen-stremio"])
    if (stopped.ok) lines.push("stopped container nightscreen-stremio")
  }
  try {
    const pid = Number.parseInt(fs.readFileSync(pidFile(), "utf8").trim(), 10)
    if (pid > 0) {
      try {
        process.kill(pid, "SIGTERM")
        lines.push("stopped standalone server")
      } catch {
        // already gone
      }
    }
  } catch {
    // no pid file
  }
  if (lines.length === 0) lines.push("no Nightscreen-managed streaming server was running")
  return lines.join("\n")
}

async function waitStream(wantUp: boolean): Promise<boolean> {
  for (let i = 0; i < 40; i++) {
    const status = await streamStatus()
    if (status.running === wantUp) return true
    await new Promise((r) => setTimeout(r, 500))
  }
  return false
}

export async function stremioAction(action: "start" | "stop" | "restart"): Promise<ActionResponse> {
  const log: string[] = []
  try {
    if (action === "stop" || action === "restart") {
      log.push(await stopStream())
      await waitStream(false)
    }
    if (action === "start" || action === "restart") {
      const current = await streamStatus()
      if (current.running && current.cors && action === "start") {
        log.push("already running with NO_CORS")
      } else {
        if (current.running && !current.cors) {
          log.push("streaming server is running without NO_CORS; leaving it, use restart after quitting Stremio")
        } else if (!current.running) {
          log.push(await startStream())
          const up = await waitStream(true)
          if (!up) return { state: "error", log: log.join("\n") + "\nstreaming server did not answer" }
        }
      }
    }
    const after = await streamStatus()
    if (action !== "stop" && after.running && !after.cors && action === "restart") {
      // restart stopped ours; if something else still answers without CORS, report it
    }
    return { state: "ok", log: log.filter(Boolean).join("\n") }
  } catch (err) {
    log.push(err instanceof Error ? err.message : String(err))
    return { state: "error", log: log.join("\n") }
  }
}

// --- Autostart ---------------------------------------------------------------

function linuxUnitPath(): string {
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "systemd", "user", "nightscreen.service")
}

function macPlistPath(): string {
  return path.join(os.homedir(), "Library", "LaunchAgents", "is.wherekevin.nightscreen.plist")
}

const WIN_TASK = "Nightscreen"

async function systemdUserAvailable(): Promise<boolean> {
  if (process.platform !== "linux") return false
  const r = await run("systemctl", ["--user", "is-system-running"], 5000)
  return r.ok || /degraded|running|starting/.test(r.log)
}

export async function autostartStatus(): Promise<SetupStatus["autostart"]> {
  const osName = setupOs()
  if (osName === "linux") {
    const supported = await systemdUserAvailable()
    if (!supported) return { enabled: false, supported: false }
    const enabled = await run("systemctl", ["--user", "is-enabled", "nightscreen.service"], 5000)
    return { enabled: enabled.ok && enabled.log.trim() === "enabled", supported: true }
  }
  if (osName === "macos") {
    return { enabled: fs.existsSync(/*turbopackIgnore: true*/ macPlistPath()), supported: true }
  }
  const q = await run("schtasks", ["/Query", "/TN", WIN_TASK], 8000)
  return { enabled: q.ok, supported: true }
}

function renderLinuxUnit(): string {
  const src = fs.readFileSync(path.join(appRoot(), "scripts", "nightscreen.service"), "utf8")
  const root = appRoot()
  return src
    .split("\n")
    .map((line) => (line.startsWith("WorkingDirectory=") ? "WorkingDirectory=" + root.replaceAll("%", "%%") : line))
    .join("\n")
}

function macPlist(): string {
  const root = appRoot()
  const log = path.join(os.homedir(), "Library", "Logs", "nightscreen.log")
  const pathEnv = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
    '<plist version="1.0"><dict>\n' +
    "<key>Label</key><string>is.wherekevin.nightscreen</string>\n" +
    "<key>WorkingDirectory</key><string>" + root + "</string>\n" +
    "<key>ProgramArguments</key><array><string>/bin/bash</string><string>-lc</string><string>npm run start</string></array>\n" +
    "<key>EnvironmentVariables</key><dict><key>PATH</key><string>" + pathEnv + "</string><key>PORT</key><string>3847</string><key>NODE_ENV</key><string>production</string></dict>\n" +
    "<key>RunAtLoad</key><true/>\n" +
    "<key>KeepAlive</key><true/>\n" +
    "<key>StandardOutPath</key><string>" + log + "</string>\n" +
    "<key>StandardErrorPath</key><string>" + log + "</string>\n" +
    "</dict></plist>\n"
}

export async function setAutostart(enabled: boolean): Promise<SetupStatus["autostart"]> {
  const osName = setupOs()
  if (osName === "linux") {
    if (!(await systemdUserAvailable())) return { enabled: false, supported: false }
    const unit = linuxUnitPath()
    if (enabled) {
      fs.mkdirSync(path.dirname(unit), { recursive: true })
      fs.writeFileSync(unit, renderLinuxUnit())
      await run("systemctl", ["--user", "daemon-reload"])
      await run("systemctl", ["--user", "enable", "--now", "nightscreen.service"])
    } else {
      await run("systemctl", ["--user", "disable", "--now", "nightscreen.service"])
    }
    return autostartStatus()
  }
  if (osName === "macos") {
    const plist = macPlistPath()
    if (enabled) {
      fs.mkdirSync(path.dirname(plist), { recursive: true })
      fs.writeFileSync(plist, macPlist())
      await run("launchctl", ["unload", plist])
      await run("launchctl", ["load", "-w", plist])
    } else {
      await run("launchctl", ["unload", "-w", plist])
      fs.rmSync(plist, { force: true })
    }
    return autostartStatus()
  }
  if (enabled) {
    const root = appRoot()
    const tr = 'cmd /c cd /d "' + root + '" && npm.cmd run start'
    await run("schtasks", ["/Create", "/F", "/SC", "ONLOGON", "/TN", WIN_TASK, "/TR", tr])
  } else {
    await run("schtasks", ["/Delete", "/F", "/TN", WIN_TASK])
  }
  return autostartStatus()
}

// --- Tailscale ---------------------------------------------------------------

function tailscaleBin(): string | null {
  const names = process.platform === "win32" ? ["tailscale.exe"] : ["tailscale"]
  const extra = process.platform === "darwin"
    ? ["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/opt/homebrew/bin/tailscale", "/usr/local/bin/tailscale"]
    : process.platform === "win32"
      ? [path.join(process.env.ProgramFiles || "C:\\Program Files", "Tailscale", "tailscale.exe")]
      : ["/usr/bin/tailscale"]
  for (const name of names) {
    for (const dir of (process.env.PATH || "").split(path.delimiter)) {
      const candidate = path.join(/*turbopackIgnore: true*/ dir, name)
      if (dir && fs.existsSync(/*turbopackIgnore: true*/ candidate)) return candidate
    }
  }
  for (const candidate of extra) if (fs.existsSync(/*turbopackIgnore: true*/ candidate)) return candidate
  return null
}

type TsStatus = { installed: boolean; loggedIn: boolean; state: TailscaleState; hostname?: string; url?: string }

export async function tailscaleStatus(): Promise<TsStatus> {
  const bin = tailscaleBin()
  if (!bin) return { installed: false, loggedIn: false, state: "not_installed" }
  const r = await run(bin, ["status", "--json"], 8000)
  if (!r.ok && !r.log.startsWith("{")) {
    return { installed: true, loggedIn: false, state: "error" }
  }
  try {
    const json = JSON.parse(r.log) as {
      BackendState?: string
      Self?: { DNSName?: string; HostName?: string }
    }
    const dns = json.Self?.DNSName?.replace(/\.$/, "")
    const loggedIn = json.BackendState === "Running"
    const state: TailscaleState = loggedIn ? "logged_in" : "needs_login"
    return {
      installed: true,
      loggedIn,
      state,
      ...(dns ? { hostname: dns, url: "http://" + dns + ":3847" } : {}),
    }
  } catch {
    return { installed: true, loggedIn: false, state: "needs_login" }
  }
}

function installCommand(): { cmd: string; args: string[]; privilege: string } | null {
  const osName = setupOs()
  if (osName === "macos") return { cmd: "brew", args: ["install", "tailscale"], privilege: "brew install tailscale" }
  if (osName === "linux") {
    // Tailscale's own installer picks the right package manager on any common distro.
    return { cmd: "sh", args: ["-c", "curl -fsSL https://tailscale.com/install.sh | sudo -n sh"], privilege: "curl -fsSL https://tailscale.com/install.sh | sh" }
  }
  return { cmd: "winget", args: ["install", "--id", "tailscale.tailscale", "-e", "--accept-source-agreements", "--accept-package-agreements"], privilege: "winget install --id tailscale.tailscale -e" }
}

async function loginUrl(bin: string): Promise<string | undefined> {
  // tailscale up prints a login URL and waits. Stop it once the URL appears.
  const child = spawn(bin, ["up", "--timeout=20s"], { stdio: ["ignore", "pipe", "pipe"] })
  let out = ""
  const found = await new Promise<string | undefined>((resolve) => {
    const timer = setTimeout(() => {
      child.kill("SIGTERM")
      resolve(undefined)
    }, 20000)
    const onData = (chunk: Buffer) => {
      out += chunk.toString()
      const match = out.match(/https:\/\/login\.tailscale\.com\/\S+/)
      if (match) {
        clearTimeout(timer)
        child.kill("SIGTERM")
        resolve(match[0])
      }
    }
    child.stdout?.on("data", onData)
    child.stderr?.on("data", onData)
    child.on("exit", () => {
      clearTimeout(timer)
      const match = out.match(/https:\/\/login\.tailscale\.com\/\S+/)
      resolve(match?.[0])
    })
  })
  return found
}

export async function installTailscale(): Promise<TailscaleInstallResponse> {
  const before = await tailscaleStatus()
  if (before.loggedIn) return { state: "logged_in", nextStep: "Tailscale is installed and signed in." }
  if (before.installed) {
    const bin = tailscaleBin()
    const authUrl = bin ? await loginUrl(bin) : undefined
    if (authUrl) return { state: "needs_login", nextStep: "Open the login link and sign in to Tailscale.", authUrl }
    return { state: "needs_login", nextStep: "Run tailscale up in a terminal and open the login link it prints." }
  }
  const plan = installCommand()
  if (!plan) return { state: "error", nextStep: "Tailscale can't be installed automatically on this system." }
  const result = await run(plan.cmd, plan.args, 180000)
  const after = await tailscaleStatus()
  if (after.installed) {
    if (after.loggedIn) return { state: "logged_in", nextStep: "Tailscale is installed and signed in." }
    const bin = tailscaleBin()
    const authUrl = bin ? await loginUrl(bin) : undefined
    return {
      state: "needs_login",
      nextStep: authUrl ? "Open the login link and sign in to Tailscale." : "Run tailscale up and open the login link it prints.",
      ...(authUrl ? { authUrl } : {}),
    }
  }
  if (/password|sudo|administrator|access is denied|a terminal is required|privilege/i.test(result.log) || !result.ok) {
    return { state: "needs_privilege", nextStep: "Run this yourself: " + plan.privilege }
  }
  return { state: "error", nextStep: result.log || "Tailscale installation failed." }
}

// --- Update ------------------------------------------------------------------

export async function updateNightscreen(): Promise<ActionResponse> {
  const root = appRoot()
  const log: string[] = []
  if (!fs.existsSync(/*turbopackIgnore: true*/ path.join(root, ".git"))) {
    return { state: "error", log: "This copy of Nightscreen isn't a git checkout, so it can't update itself." }
  }
  const pull = await run("git", ["-C", root, "pull", "--ff-only"], 120000)
  log.push(pull.log || "git pull")
  if (!pull.ok) return { state: "error", log: log.join("\n") }
  const install = await run("npm", ["ci", "--include=dev", "--no-audit", "--no-fund"], 300000)
  log.push(install.log.split("\n").slice(-8).join("\n"))
  if (!install.ok) return { state: "error", log: log.join("\n") }
  const build = await run("npm", ["run", "build"], 300000)
  log.push(build.ok ? "build ok" : build.log)
  if (!build.ok) return { state: "error", log: log.join("\n") }

  // Restart after the response is sent.
  const restarter = spawn(process.execPath, ["-e", restartScript(root)], {
    cwd: root,
    detached: true,
    stdio: "ignore",
    env: process.env,
  })
  restarter.unref()
  log.push("restarting Nightscreen")
  return { state: "ok", log: log.join("\n") }
}

function restartScript(root: string): string {
  const port = process.env.PORT || "3847"
  return [
    "const { spawn } = require('child_process');",
    "setTimeout(() => {",
    "  try { process.kill(" + process.pid + ", 'SIGTERM'); } catch {}",
    "  setTimeout(() => {",
    "    const child = spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'start'], {",
    "      cwd: " + JSON.stringify(root) + ",",
    "      detached: true,",
    "      stdio: 'ignore',",
    "      env: { ...process.env, PORT: " + JSON.stringify(port) + " },",
    "    });",
    "    child.unref();",
    "  }, 1500);",
    "}, 800);",
  ].join("")
}
