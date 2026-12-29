// @ts-check
/**
 * Nightscreen desktop app: runs the Nightscreen server in the background,
 * shows the panel in its own window, and puts Start, Next, Stop and friends
 * in a tray menu. Closing the window keeps Nightscreen running in the tray
 * (where the desktop has one); quitting, however it happens, stops TV mode and
 * shuts everything down.
 */
const {
  app,
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  clipboard,
  dialog,
  nativeImage,
  nativeTheme,
  screen,
  session,
  shell,
  utilityProcess,
} = require("electron")
const { execFile, execFileSync } = require("child_process")
const fs = require("fs")
const net = require("net")
const os = require("os")
const path = require("path")

const APP_NAME = "Nightscreen"
const DEFAULT_PORT = 3847
/** How often the tray re-reads the status: often while it's all you see, less while the window is open. */
const POLL_MS = 5000
const POLL_MS_WINDOW_OPEN = 15_000
/** How long quitting waits for TV mode to stop before it goes anyway. */
const STOP_TIMEOUT_MS = 3000
/** A server that crashes this often in this long is broken, not unlucky. */
const RESTART_LIMIT = 3
const RESTART_WINDOW_MS = 2 * 60_000

app.setName(APP_NAME)
// Windows groups the taskbar button and notifications by this id.
if (process.platform === "win32") app.setAppUserModelId("io.github.idkwherekevinis.nightscreen")
const IS_MAC = process.platform === "darwin"

// ---- Where things live ------------------------------------------------------

/** Packaged: inside the app's resources. From a checkout: the repo itself. */
const RESOURCES = app.isPackaged ? process.resourcesPath : path.join(__dirname, "..")
/** From a checkout, the server built by `npm run desktop:prepare`. */
const DEV_SERVER_DIR = path.join(RESOURCES, "dist-desktop", "server")
const APP_ROOT = app.isPackaged ? path.join(RESOURCES, "app-root") : RESOURCES
const ICONS = path.join(__dirname, "icons")
const { lanEnabled, bindHost } = require(path.join(APP_ROOT, "scripts", "bind-host.cjs"))
const { createSupervisor } = require("./supervise.cjs")
/**
 * Your shelf, settings and log: ~/.config/Nightscreen/data on Linux,
 * ~/Library/Application Support/Nightscreen/data on macOS and
 * %APPDATA%\Nightscreen\data on Windows.
 */
const DATA_DIR = path.join(app.getPath("userData"), "data")
/** The unpacked server (one folder per build) and server.json, which says which one runs where. */
const RUNTIME_DIR = path.join(app.getPath("userData"), "runtime")
const SERVER_INFO = path.join(RUNTIME_DIR, "server.json")
const WINDOW_STATE = path.join(app.getPath("userData"), "window-state.json")

// ---- State ------------------------------------------------------------------

/** @type {BrowserWindow | null} */
let win = null
/** @type {Tray | null} */
let tray = null
/** @type {Electron.UtilityProcess | null} */
let server = null
/** True once our server answers; a crash before that is a boot failure. */
let serverReady = false
/** A server left from an earlier run of this same build that we use instead of starting one. */
let adoptedPid = 0
/** @type {string} */
let serverDir = ""
/** @type {fs.WriteStream | null} */
let serverLog = null
let port = DEFAULT_PORT
/** True when the running server listens on the Wi-Fi, not just on this computer. */
let boundLan = false
let rebinding = false
let booted = false
let quitting = false
let shutdownStarted = false
let shutdownDone = false
/** @type {any} */
let lastStatus = null
/** @type {NodeJS.Timeout | undefined} */
let pollTimer
let trayKey = ""
// macOS can't pass --hidden to a login item, but says when it opened us at login.
const startHidden =
  process.argv.includes("--hidden") || (IS_MAC && app.getLoginItemSettings().wasOpenedAtLogin)

const baseUrl = () => `http://127.0.0.1:${port}`
/** @param {number} ms */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ---- Single instance: opening Nightscreen again shows the window -----------

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on("second-instance", () => {
    if (booted) showWindow()
  })
  app.whenReady().then(boot).catch((err) => {
    // Quitting while the server was still starting isn't a failure.
    if (quitting) return
    // The one dialog for a failed start (the server's exit handler stays quiet until it is up).
    dialog.showErrorBox(APP_NAME, `Nightscreen couldn't start.\n\n${err instanceof Error ? err.message : err}`)
    stopServer()
    app.exit(1)
  })
}

// ---- Talking to the server --------------------------------------------------

let token = ""
let tokenReadAt = 0

/**
 * The token that lets this app's own window and menu skip the PIN. The
 * server writes it when it first needs it, so until then look again at most
 * every 30 s rather than read the disk on every request.
 */
function internalToken() {
  if (token || Date.now() - tokenReadAt < 30_000) return token
  tokenReadAt = Date.now()
  try {
    token = fs.readFileSync(path.join(DATA_DIR, ".internal-token"), "utf8").trim()
  } catch {
    token = ""
  }
  return token
}

/** After a 401 the file may have changed: read it again next time. */
function forgetToken() {
  token = ""
  tokenReadAt = 0
}

/**
 * @param {string} pathname
 * @param {RequestInit} [init]
 * @param {number} [p] the port, when it isn't (yet) the app's
 */
async function api(pathname, init = {}, p = port) {
  const headers = new Headers(init.headers)
  const t = internalToken()
  if (t) headers.set("X-Nightscreen-Token", t)
  if (init.body) headers.set("Content-Type", "application/json")
  const res = await fetch(`http://127.0.0.1:${p}${pathname}`, {
    ...init,
    headers,
    signal: init.signal ?? AbortSignal.timeout(20_000),
  })
  if (res.status === 401) forgetToken()
  return res
}

/**
 * True when a Nightscreen server answers on `p`. A 401 counts: a PIN is set
 * and the token file isn't there yet, but it is still Nightscreen.
 * @param {number} p
 */
async function isNightscreenOn(p) {
  try {
    const res = await api("/api/status", { signal: AbortSignal.timeout(1500) }, p)
    if (res.status === 401) return true
    if (!res.ok) return false
    const body = await res.json()
    return typeof body?.runtime === "object"
  } catch {
    return false
  }
}

// ---- Which server, where ----------------------------------------------------

/**
 * Names this build of the server: the app version and the archive's sha256
 * (written by prepare.mjs), so a rebuilt server is unpacked again even when
 * the version number didn't change.
 */
function serverStamp() {
  if (!app.isPackaged) return `dev-${app.getVersion()}`
  try {
    const sha = fs.readFileSync(path.join(RESOURCES, "server.sha256"), "utf8").trim()
    if (/^[a-f0-9]{64}$/.test(sha)) return `${app.getVersion()}-${sha.slice(0, 16)}`
  } catch {
    // Older packages had no checksum; fall back to the size.
  }
  return `${app.getVersion()}-${fs.statSync(path.join(RESOURCES, "server.tar.gz")).size}`
}

/** @returns {{ pid: number, port: number, stamp: string, lan: boolean } | null} */
function readServerInfo() {
  try {
    const info = JSON.parse(fs.readFileSync(SERVER_INFO, "utf8"))
    if (
      Number.isInteger(info?.pid) &&
      Number.isInteger(info?.port) &&
      typeof info?.stamp === "string" &&
      typeof info?.lan === "boolean"
    ) {
      return info
    }
  } catch {
    // None yet, or unreadable: start fresh.
  }
  return null
}

/** @param {number} pid */
function writeServerInfo(pid) {
  try {
    fs.mkdirSync(RUNTIME_DIR, { recursive: true })
    fs.writeFileSync(SERVER_INFO, JSON.stringify({ pid, port, stamp: serverStamp(), lan: boundLan }))
  } catch {
    // Only used to recognise our own server next time.
  }
}

/** @param {number} pid */
function processAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    // ESRCH: gone. EPERM: another user's process, so not our server either.
    return false
  }
}

/**
 * Our server dies with the app, so one that is still up belongs to another
 * program (the `anime` service, an older Nightscreen left running). Use it
 * only if server.json says this very build started it on that port with the
 * current Wi-Fi setting, its process is alive, and it answers with our token;
 * anything else may be another version, so start our own next to it.
 * @param {{ pid: number, port: number, stamp: string, lan: boolean } | null} info
 */
async function canReuse(info) {
  if (!info || info.stamp !== serverStamp() || info.lan !== lanEnabled(DATA_DIR) || !processAlive(info.pid)) return false
  try {
    const res = await api("/api/status", { signal: AbortSignal.timeout(1500) }, info.port)
    if (!res.ok) return false
    return typeof (await res.json())?.runtime === "object"
  } catch {
    return false
  }
}

/**
 * The packaged server comes as resources/server.tar.gz. Unpack it once per
 * build into the user folder and clear out older copies.
 * @param {string} stamp
 */
function unpackServer(stamp) {
  const tarFile = path.join(RESOURCES, "server.tar.gz")
  const target = path.join(RUNTIME_DIR, stamp)
  const dir = path.join(target, "server")
  if (fs.existsSync(path.join(target, ".ready"))) return dir

  fs.rmSync(target, { recursive: true, force: true })
  fs.mkdirSync(target, { recursive: true })
  // tar comes with macOS, Linux and Windows 10 and later; all of them read gzip.
  const tar =
    process.platform === "win32"
      ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe")
      : "tar"
  execFileSync(tar, ["-xzf", tarFile, "-C", target], { windowsHide: true })
  fs.writeFileSync(path.join(target, ".ready"), stamp)
  for (const name of fs.readdirSync(RUNTIME_DIR)) {
    if (name === stamp || name === path.basename(SERVER_INFO)) continue
    try {
      fs.rmSync(path.join(RUNTIME_DIR, name), { recursive: true, force: true })
    } catch {
      // Windows won't delete files an old server still has open; try next time.
    }
  }
  return dir
}

/** @param {number} p */
function portIsFree(p) {
  return new Promise((resolve) => {
    const probe = net.createServer()
    probe.once("error", () => resolve(false))
    probe.once("listening", () => probe.close(() => resolve(true)))
    probe.listen(p, "0.0.0.0")
  })
}

/** @param {number} preferred */
async function pickPort(preferred) {
  const candidates = [preferred]
  for (let p = DEFAULT_PORT; p < DEFAULT_PORT + 20; p++) if (p !== preferred) candidates.push(p)
  for (const p of candidates) {
    if (await portIsFree(p)) return p
  }
  throw new Error(`No free port between ${DEFAULT_PORT} and ${DEFAULT_PORT + 19}`)
}

// ---- Running the server -----------------------------------------------------

async function startServer() {
  serverDir = app.isPackaged ? unpackServer(serverStamp()) : DEV_SERVER_DIR
  if (!fs.existsSync(path.join(serverDir, "server.js"))) {
    throw new Error(
      `The server isn't built yet (${path.join(serverDir, "server.js")} is missing). Run: npm run desktop:prepare`,
    )
  }
  fs.mkdirSync(DATA_DIR, { recursive: true })
  serverLog = fs.createWriteStream(path.join(DATA_DIR, "server.log"), { flags: "a" })
  const previous = readServerInfo()
  if (previous && (await canReuse(previous))) {
    port = previous.port
    boundLan = previous.lan
    adoptedPid = previous.pid
    return
  }
  await launchServer(DEFAULT_PORT)
  const expected = previous?.port ?? DEFAULT_PORT
  if (port !== expected) notifyPortChanged(expected)
}

/** @param {string} line */
function logLine(line) {
  serverLog?.write(`[desktop ${new Date().toISOString()}] ${line}\n`)
}

/**
 * Runs server.js in an Electron utility process. Unlike a spawned child, it
 * can't outlive the app: if the app is killed, the server goes with it.
 * @param {number} preferredPort
 */
async function launchServer(preferredPort) {
  port = await pickPort(preferredPort)
  serverReady = false
  boundLan = lanEnabled(DATA_DIR)
  const child = utilityProcess.fork(path.join(serverDir, "server.js"), [], {
    cwd: serverDir,
    stdio: "pipe",
    serviceName: `${APP_NAME} server`,
    env: {
      ...process.env,
      PATH: serverPath(),
      NODE_ENV: "production",
      PORT: String(port),
      HOSTNAME: bindHost(DATA_DIR),
      NIGHTSCREEN_BIND_HOST: bindHost(DATA_DIR),
      NIGHTSCREEN_PORT: String(port),
      NIGHTSCREEN_DATA_DIR: DATA_DIR,
      NIGHTSCREEN_APP_ROOT: APP_ROOT,
      NIGHTSCREEN_DESKTOP: "1",
    },
  })
  server = child
  child.stdout?.on("data", (chunk) => serverLog?.write(chunk))
  child.stderr?.on("data", (chunk) => serverLog?.write(chunk))
  child.on("error", (type, location) => logLine(`server error: ${type} at ${location}`))
  /** @type {number | null} */
  let exitCode = null
  child.once("exit", (code) => {
    exitCode = code
    onServerExit(child, code)
  })

  for (let i = 0; i < 100; i++) {
    if (exitCode !== null) {
      throw new Error(`The server stopped while starting (code ${exitCode}). See ${path.join(DATA_DIR, "server.log")}.`)
    }
    if (await isNightscreenOn(port)) {
      serverReady = true
      writeServerInfo(child.pid ?? 0)
      return
    }
    await sleep(200)
  }
  child.kill()
  throw new Error(`The server didn't answer on port ${port}. See ${path.join(DATA_DIR, "server.log")}.`)
}

/**
 * @param {Electron.UtilityProcess} child
 * @param {number} code
 */
function onServerExit(child, code) {
  if (server !== child) return // An earlier one, already replaced.
  server = null
  const wasReady = serverReady
  serverReady = false
  // Quitting stops it on purpose; a failed start is reported by whoever started it.
  if (quitting || !wasReady) return
  logLine(`server stopped (code ${code})`)
  void supervisor.recover(code)
}

/**
 * Start the server again on its port. True when it is up; false when it
 * didn't start, which the supervisor treats as a crash.
 */
async function relaunchServer() {
  const before = port
  try {
    await launchServer(before)
  } catch (err) {
    logLine(`restart failed: ${err instanceof Error ? err.message : err}`)
    return false
  }
  logLine(`server restarted on port ${port}`)
  if (port !== before) {
    trustOwnWindow()
    if (win && !win.isDestroyed()) void win.loadURL(`${baseUrl()}/local`)
    notifyPortChanged(before)
  }
  void pollStatus()
  return true
}

/** Restarts a crashed server, with a limit; a deliberate Wi-Fi rebind is not a crash (supervise.cjs). */
const supervisor = createSupervisor({
  relaunch: relaunchServer,
  giveUp: (code) => {
    dialog.showErrorBox(
      APP_NAME,
      `The Nightscreen server keeps stopping (last code ${code}). Details are in ${path.join(DATA_DIR, "server.log")}.`,
    )
    app.quit()
  },
  quitting: () => quitting,
  sleep,
  limit: RESTART_LIMIT,
  windowMs: RESTART_WINDOW_MS,
})

/** Stop the server, ours or the one we adopted. Safe to call more than once. */
function stopServer() {
  if (server) {
    server.kill()
    server = null
  }
  if (adoptedPid) {
    try {
      process.kill(adoptedPid)
    } catch {
      // Already gone.
    }
    adoptedPid = 0
  }
  // server.json stays: its port is what the next start compares against, and
  // its pid no longer runs, so it can't be mistaken for a live server.
}

/**
 * The Wi-Fi setting changed: stop the server, wait for it to let go of the
 * port, and start it again listening on the new address.
 */
async function rebindServer() {
  const old = server
  const pid = adoptedPid
  logLine(`Wi-Fi access changed, restarting the server`)
  stopServer()
  if (old) await new Promise((resolve) => old.once("exit", resolve))
  else for (let i = 0; i < 50 && processAlive(pid); i++) await sleep(100)
  await supervisor.rebind()
}

/**
 * Apps opened from the macOS Dock or Finder get a bare PATH, so add the usual
 * Homebrew folders for mpv. Elsewhere PATH is left as it is.
 */
function serverPath() {
  const current = process.env.PATH || ""
  if (!IS_MAC) return current
  const extra = ["/opt/homebrew/bin", "/usr/local/bin"].filter((dir) => !current.split(":").includes(dir))
  return [current, ...extra].filter(Boolean).join(":")
}

function remoteUrls() {
  if (!boundLan) return []
  return lanAddresses().map((ip) => `http://${ip}:${port}/remote`)
}

/**
 * The phone remote is bookmarked by address, so say when the port moved.
 * @param {number} previousPort
 */
function notifyPortChanged(previousPort) {
  logLine(`port ${previousPort} was taken, using ${port}`)
  if (!Notification.isSupported()) return
  const [remote] = remoteUrls()
  new Notification({
    title: `${APP_NAME} moved to port ${port}`,
    body:
      `Port ${previousPort} is in use by another program, so the phone remote address changed` +
      (remote ? ` to ${remote}.` : "."),
    icon: appIcon(),
  }).show()
}

// ---- Window -----------------------------------------------------------------

function appIcon() {
  return nativeImage.createFromPath(path.join(ICONS, "512x512.png"))
}

/**
 * Where the window was last time, if that's still on a screen.
 * @returns {{ x?: number, y?: number, width: number, height: number, maximized: boolean }}
 */
function loadWindowState() {
  const fallback = { width: 1280, height: 860, maximized: false }
  try {
    const s = JSON.parse(fs.readFileSync(WINDOW_STATE, "utf8"))
    if (!(s.width >= 380 && s.height >= 560)) return fallback
    const state = { width: s.width, height: s.height, maximized: !!s.maximized }
    const onScreen = screen.getAllDisplays().some(({ workArea: a }) => {
      return s.x < a.x + a.width && s.x + s.width > a.x && s.y < a.y + a.height && s.y + s.height > a.y
    })
    return onScreen ? { ...state, x: s.x, y: s.y } : state
  } catch {
    return fallback
  }
}

/** @param {BrowserWindow} w */
function saveWindowState(w) {
  try {
    const bounds = w.getNormalBounds()
    fs.writeFileSync(WINDOW_STATE, JSON.stringify({ ...bounds, maximized: w.isMaximized() }))
  } catch {
    // Not worth failing a close over.
  }
}

/** True for pages of our own server (not, say, http://127.0.0.1:3847@evil.example). @param {string} url */
function isOwnPage(url) {
  try {
    return new URL(url).origin === new URL(baseUrl()).origin
  } catch {
    return false
  }
}

function showWindow() {
  // On a Mac the Dock icon only shows while the window is open.
  if (IS_MAC) void app.dock?.show()
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    return
  }
  const state = loadWindowState()
  const w = new BrowserWindow({
    x: state.x,
    y: state.y,
    width: state.width,
    height: state.height,
    minWidth: 380,
    minHeight: 560,
    title: APP_NAME,
    icon: appIcon(),
    // The panel's own paper and ink, so the window never flashes black.
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#15161f" : "#f3ead6",
    autoHideMenuBar: true,
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  })
  win = w
  w.removeMenu()
  w.once("ready-to-show", () => {
    // maximize() would show the window before its page is ready.
    if (state.maximized) w.maximize()
    w.show()
  })
  // Links that leave Nightscreen (IMDb, AniList) open in the normal browser.
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url)
    return { action: "deny" }
  })
  w.webContents.on("will-navigate", (event, url) => {
    if (!isOwnPage(url)) {
      event.preventDefault()
      if (/^https?:/.test(url)) void shell.openExternal(url)
    }
  })
  // Closing really closes the window, which frees its renderer (100-200 MB);
  // with a tray Nightscreen keeps running and showWindow makes a new one.
  w.on("close", () => saveWindowState(w))
  w.on("closed", () => {
    if (win === w) win = null
    if (IS_MAC && tray && !quitting) app.dock?.hide()
    if (!quitting) schedulePoll()
  })
  void w.loadURL(`${baseUrl()}/local`)
  schedulePoll()
}

/** The app's own window never needs the PIN. Call again when the port changes. */
function trustOwnWindow() {
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: [`http://127.0.0.1:${port}/*`] },
    (details, callback) => {
      const t = internalToken()
      if (t) details.requestHeaders["X-Nightscreen-Token"] = t
      callback({ requestHeaders: details.requestHeaders })
    },
  )
}

// ---- Start at login (Linux autostart; macOS and Windows login items) --------

function autostartFile() {
  const config = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config")
  return path.join(config, "autostart", "nightscreen.desktop")
}

function launchCommand() {
  // An AppImage moves its mount on every run, so point at the AppImage itself.
  const exe = process.env.APPIMAGE || process.execPath
  const args = app.isPackaged ? [] : [JSON.stringify(path.join(__dirname, ".."))]
  return [JSON.stringify(exe), ...args, "--hidden"].join(" ")
}

/** Windows matches the login item by its arguments too, so ask with the same ones it was set with. */
const LOGIN_ITEM = { args: ["--hidden"] }

function startsAtLogin() {
  if (process.platform !== "linux") return app.getLoginItemSettings(LOGIN_ITEM).openAtLogin
  return fs.existsSync(autostartFile())
}

/** @param {boolean} on */
function setStartAtLogin(on) {
  if (process.platform !== "linux") {
    // Windows passes --hidden; macOS reports wasOpenedAtLogin instead (see startHidden).
    app.setLoginItemSettings({ openAtLogin: on, ...LOGIN_ITEM })
    return
  }
  const file = autostartFile()
  if (!on) {
    fs.rmSync(file, { force: true })
    return
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(
    file,
    [
      "[Desktop Entry]",
      "Type=Application",
      `Name=${APP_NAME}`,
      "Comment=Anime TV from your shelf, in the background",
      `Exec=${launchCommand()}`,
      "Icon=nightscreen",
      "Terminal=false",
      "X-GNOME-Autostart-enabled=true",
      "",
    ].join("\n"),
  )
}

// ---- Tray -------------------------------------------------------------------

/**
 * @param {string} action
 * @param {Record<string, unknown>} [extra] more fields for the request, such as a channel id
 */
async function tv(action, extra = {}) {
  try {
    const res = await api("/api/tv", { method: "POST", body: JSON.stringify({ action, ...extra }) })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`)
    lastStatus = body
  } catch (err) {
    // A radio item has already moved its check: build the menu again from
    // the last known state, even though nothing in it changed.
    trayKey = ""
    dialog.showErrorBox(APP_NAME, err instanceof Error ? err.message : String(err))
  }
  refreshTray()
}

/**
 * The channels for the tray's Channel menu: Everything first, then the
 * user's own, with the one picks come from now. A channel id that no longer
 * exists counts as Everything, as on the server.
 */
function trayChannels() {
  /** @type {{ id: string, name: string }[]} */
  const list = Array.isArray(lastStatus?.channels)
    ? lastStatus.channels
        .filter((/** @type {any} */ c) => c && typeof c.id === "string" && typeof c.name === "string")
        .map((/** @type {any} */ c) => ({ id: c.id, name: c.name }))
    : []
  const wanted = lastStatus?.runtime?.activeChannelId
  const active = list.some((c) => c.id === wanted) ? wanted : null
  return { list, active }
}

async function pollStatus() {
  if (serverReady && !rebinding && lanEnabled(DATA_DIR) !== boundLan) {
    rebinding = true
    void rebindServer().finally(() => {
      rebinding = false
    })
  }
  try {
    const res = await api("/api/status")
    if (res.ok) lastStatus = await res.json()
  } catch {
    // Keep the last known state.
  }
  refreshTray()
}

/** Poll again after a pause that depends on whether the window is open. */
function schedulePoll() {
  if (!booted) return
  clearTimeout(pollTimer)
  const windowOpen = !!win && !win.isDestroyed() && win.isVisible()
  pollTimer = setTimeout(() => {
    void pollStatus().finally(() => {
      if (!quitting) schedulePoll()
    })
  }, windowOpen ? POLL_MS_WINDOW_OPEN : POLL_MS)
}

function lanAddresses() {
  const out = []
  for (const list of Object.values(os.networkInterfaces())) {
    for (const addr of list ?? []) {
      if (addr.family === "IPv4" && !addr.internal) out.push(addr.address)
    }
  }
  return out
}

function nowPlayingLabel() {
  const np = lastStatus?.runtime?.nowPlaying
  if (!lastStatus?.runtime?.running) return "TV mode is off"
  if (!np) return "Starting…"
  return np.label ? `${np.showName} · ${np.label}` : np.showName
}

/**
 * Rebuild the menu only when something on it changed: a new menu closes one
 * that is open on Linux, and rebuilding every few seconds is wasted work.
 */
function refreshTray() {
  if (!tray) return
  const running = !!lastStatus?.runtime?.running
  const label = nowPlayingLabel()
  const remotes = remoteUrls()
  const atLogin = startsAtLogin()
  const channels = trayChannels()
  const key = JSON.stringify([label, running, remotes, atLogin, channels])
  if (key === trayKey) return
  trayKey = key
  /** @type {Electron.MenuItemConstructorOptions[]} */
  const template = [
    { label, enabled: false },
    { type: "separator" },
    running
      ? { label: "Stop TV", click: () => void tv("stop") }
      : { label: "Start TV", click: () => void tv("start") },
    { label: "Next episode", enabled: running, click: () => void tv("next") },
    { label: "New show", enabled: running, click: () => void tv("skip-show") },
    {
      label: "Channel",
      submenu: [{ id: null, name: "Everything" }, ...channels.list].map((channel) => ({
        // "&" would mark a keyboard shortcut on Windows and Linux.
        label: IS_MAC ? channel.name : channel.name.replace(/&/g, "&&"),
        type: "radio",
        checked: channel.id === channels.active,
        click: () => {
          if (channel.id !== channels.active) void tv("channel", { channelId: channel.id, now: false })
        },
      })),
    },
    { type: "separator" },
    { label: "Open Nightscreen", click: () => showWindow() },
    {
      label: "Phone remote",
      submenu: remotes.length
        ? remotes.map((url) => ({ label: `Copy ${url}`, click: () => clipboard.writeText(url) }))
        : [{ label: boundLan ? "Not on a network" : "Wi-Fi access is off", enabled: false }],
    },
    {
      label: "Start at login",
      type: "checkbox",
      checked: atLogin,
      click: (item) => {
        setStartAtLogin(item.checked)
        refreshTray()
      },
    },
    { type: "separator" },
    // before-quit stops TV mode and the server.
    { label: "Quit Nightscreen", click: () => app.quit() },
  ]
  tray.setContextMenu(Menu.buildFromTemplate(template))
  tray.setToolTip(`${APP_NAME}: ${label}`)
}

function trayImage() {
  if (IS_MAC) {
    // A black "template" image: macOS recolors it for light and dark menu bars.
    const image = nativeImage.createFromPath(path.join(ICONS, "trayTemplate.png"))
    image.setTemplateImage(true)
    return image
  }
  const size = process.platform === "win32" ? 16 : 22
  return nativeImage.createFromPath(path.join(ICONS, "tray.png")).resize({ width: size, height: size })
}

/**
 * Electron's Linux tray is a StatusNotifierItem. Without a host for it (GNOME
 * without the AppIndicator extension) the icon silently goes nowhere, so ask
 * D-Bus whether a watcher is running. Any error counts as "no tray".
 * @returns {Promise<boolean>}
 */
function hasTrayHost() {
  if (process.platform !== "linux") return Promise.resolve(true)
  return new Promise((resolve) => {
    execFile(
      "dbus-send",
      [
        "--session",
        "--print-reply",
        "--reply-timeout=1500",
        "--dest=org.freedesktop.DBus",
        "/org/freedesktop/DBus",
        "org.freedesktop.DBus.NameHasOwner",
        "string:org.kde.StatusNotifierWatcher",
      ],
      { timeout: 2500 },
      (err, stdout) => resolve(!err && /boolean true/.test(String(stdout))),
    )
  })
}

async function createTray() {
  if (!(await hasTrayHost())) return // No tray here: closing the window quits instead.
  try {
    tray = new Tray(trayImage())
  } catch {
    tray = null
    return
  }
  // macOS opens the menu on click; Windows and Linux open the window.
  if (!IS_MAC) tray.on("click", () => showWindow())
  refreshTray()
}

// ---- Life cycle -------------------------------------------------------------

async function boot() {
  await startServer()
  trustOwnWindow()
  await createTray()
  booted = true
  // --hidden only makes sense with a tray to come back from.
  if (!startHidden || !tray) showWindow()
  else if (IS_MAC) app.dock?.hide()
  await pollStatus()
  schedulePoll()
}

/**
 * Stop TV mode if it is on, so mpv doesn't keep playing after Nightscreen is
 * gone. Asks for the current state first: TV may have been started from the
 * phone since the last poll, and "stop" when nothing runs would close an mpv
 * you opened yourself.
 */
async function stopTvBeforeQuit() {
  if (!serverReady && !adoptedPid) return
  let running = !!lastStatus?.runtime?.running
  try {
    const res = await api("/api/status", { signal: AbortSignal.timeout(1000) })
    if (res.ok) running = !!(await res.json())?.runtime?.running
  } catch {
    // Go by the last known state.
  }
  if (!running) return
  await api("/api/tv", {
    method: "POST",
    body: JSON.stringify({ action: "stop" }),
    signal: AbortSignal.timeout(STOP_TIMEOUT_MS),
  }).catch(() => undefined)
}

// Every way of quitting (tray, Cmd+Q, Dock, logout, a signal) comes through
// here: hold the quit once, stop TV mode and the server, then quit for real.
app.on("before-quit", (event) => {
  quitting = true
  if (shutdownDone) return
  event.preventDefault()
  if (shutdownStarted) return
  shutdownStarted = true
  clearTimeout(pollTimer)
  void stopTvBeforeQuit()
    .catch(() => undefined)
    .finally(() => {
      stopServer()
      shutdownDone = true
      app.quit()
    })
})

app.on("will-quit", () => stopServer())

// `kill`, Ctrl+C in a terminal, a session manager: quit the same way. A second
// signal while that is under way means "now".
for (const signal of /** @type {const} */ (["SIGTERM", "SIGINT"])) {
  process.on(signal, () => {
    if (!shutdownStarted) {
      app.quit()
      return
    }
    stopServer()
    app.exit(0)
  })
}

// Clicking the Dock icon on a Mac brings the window back.
app.on("activate", () => {
  if (booted) showWindow()
})

// With a tray, closing every window keeps Nightscreen going.
app.on("window-all-closed", () => {
  if (!tray) app.quit()
})
