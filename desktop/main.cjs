// @ts-check
/**
 * Nightscreen desktop app: runs the Nightscreen server in the background,
 * shows the panel in its own window, and puts Start, Next, Stop and friends
 * in a tray menu. Closing the window keeps Nightscreen running in the tray;
 * Quit in the tray menu stops TV mode and shuts everything down.
 */
const { app, BrowserWindow, Menu, Tray, clipboard, nativeImage, shell, dialog } = require("electron")
const { execFileSync, spawn } = require("child_process")
const fs = require("fs")
const net = require("net")
const os = require("os")
const path = require("path")

const APP_NAME = "Nightscreen"
const DEFAULT_PORT = 3847
const STATUS_POLL_MS = 5000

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
/**
 * Your shelf, settings and log: ~/.config/Nightscreen/data on Linux,
 * ~/Library/Application Support/Nightscreen/data on macOS and
 * %APPDATA%\Nightscreen\data on Windows.
 */
const DATA_DIR = path.join(app.getPath("userData"), "data")

// ---- State ------------------------------------------------------------------

/** @type {BrowserWindow | null} */
let win = null
/** @type {Tray | null} */
let tray = null
/** @type {import("child_process").ChildProcess | null} */
let server = null
let port = DEFAULT_PORT
let quitting = false
/** @type {any} */
let lastStatus = null
// macOS can't pass --hidden to a login item, but says when it opened us at login.
const startHidden =
  process.argv.includes("--hidden") || (IS_MAC && app.getLoginItemSettings().wasOpenedAtLogin)

const baseUrl = () => `http://127.0.0.1:${port}`

// ---- Single instance: opening Nightscreen again shows the window -----------

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on("second-instance", () => showWindow())
  app.whenReady().then(boot).catch((err) => {
    dialog.showErrorBox(APP_NAME, `Nightscreen couldn't start.\n\n${err instanceof Error ? err.message : err}`)
    app.exit(1)
  })
}

// ---- Server -----------------------------------------------------------------

/** The token that lets this app's own window and menu skip the PIN. */
function internalToken() {
  try {
    return fs.readFileSync(path.join(DATA_DIR, ".internal-token"), "utf8").trim()
  } catch {
    return ""
  }
}

/**
 * @param {string} pathname
 * @param {RequestInit} [init]
 */
async function api(pathname, init = {}) {
  const token = internalToken()
  const headers = new Headers(init.headers)
  if (token) headers.set("X-Nightscreen-Token", token)
  if (init.body) headers.set("Content-Type", "application/json")
  return fetch(`${baseUrl()}${pathname}`, { ...init, headers, signal: AbortSignal.timeout(20_000) })
}

/**
 * True when a Nightscreen server already answers on `p` (for example the
 * `anime` service).
 * @param {number} p
 */
async function isNightscreenOn(p) {
  try {
    const res = await fetch(`http://127.0.0.1:${p}/api/status`, { signal: AbortSignal.timeout(1500) })
    if (res.status === 401) return true // A PIN is set: still Nightscreen.
    if (!res.ok) return false
    const body = await res.json()
    return typeof body?.runtime === "object"
  } catch {
    return false
  }
}

/**
 * The packaged server comes as resources/server.tar. Unpack it once per app
 * version into the user folder and clear out older copies.
 */
function unpackServer() {
  const tarFile = path.join(RESOURCES, "server.tar")
  const stamp = `${app.getVersion()}-${fs.statSync(tarFile).size}`
  const runtimeDir = path.join(app.getPath("userData"), "runtime")
  const target = path.join(runtimeDir, stamp)
  const serverDir = path.join(target, "server")
  if (fs.existsSync(path.join(target, ".ready"))) return serverDir

  fs.rmSync(target, { recursive: true, force: true })
  fs.mkdirSync(target, { recursive: true })
  // tar comes with macOS, Linux and Windows 10 and later.
  const tar =
    process.platform === "win32"
      ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe")
      : "tar"
  execFileSync(tar, ["-xf", tarFile, "-C", target], { windowsHide: true })
  fs.writeFileSync(path.join(target, ".ready"), stamp)
  for (const name of fs.readdirSync(runtimeDir)) {
    if (name !== stamp) fs.rmSync(path.join(runtimeDir, name), { recursive: true, force: true })
  }
  return serverDir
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

async function pickPort() {
  for (let p = DEFAULT_PORT; p < DEFAULT_PORT + 20; p++) {
    if (await portIsFree(p)) return p
  }
  throw new Error(`No free port between ${DEFAULT_PORT} and ${DEFAULT_PORT + 19}`)
}

async function startServer() {
  if (await isNightscreenOn(DEFAULT_PORT)) {
    // Use the one that's already running rather than start a second copy.
    port = DEFAULT_PORT
    return
  }
  const serverDir = app.isPackaged ? unpackServer() : DEV_SERVER_DIR
  const serverJs = path.join(serverDir, "server.js")
  if (!fs.existsSync(serverJs)) {
    throw new Error(`The server isn't built yet (${serverJs} is missing). Run: npm run desktop:prepare`)
  }
  port = await pickPort()
  fs.mkdirSync(DATA_DIR, { recursive: true })
  const logFile = fs.openSync(path.join(DATA_DIR, "server.log"), "a")
  server = spawn(process.execPath, [serverJs], {
    cwd: serverDir,
    windowsHide: true,
    env: {
      ...process.env,
      PATH: serverPath(),
      // Run Electron's bundled Node, not another copy of the app.
      ELECTRON_RUN_AS_NODE: "1",
      NODE_ENV: "production",
      PORT: String(port),
      HOSTNAME: "0.0.0.0",
      NIGHTSCREEN_PORT: String(port),
      NIGHTSCREEN_DATA_DIR: DATA_DIR,
      NIGHTSCREEN_APP_ROOT: APP_ROOT,
    },
    stdio: ["ignore", logFile, logFile],
  })
  server.on("exit", (code) => {
    server = null
    if (!quitting) {
      dialog.showErrorBox(
        APP_NAME,
        `The Nightscreen server stopped (code ${code}). Details are in ${path.join(DATA_DIR, "server.log")}.`,
      )
      app.quit()
    }
  })
  for (let i = 0; i < 100; i++) {
    if (await isNightscreenOn(port)) return
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`The server didn't answer on port ${port}. See ${path.join(DATA_DIR, "server.log")}.`)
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

// ---- Window -----------------------------------------------------------------

function appIcon() {
  return nativeImage.createFromPath(path.join(ICONS, "512x512.png"))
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
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 380,
    minHeight: 560,
    title: APP_NAME,
    icon: appIcon(),
    backgroundColor: "#0a1412",
    autoHideMenuBar: true,
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  })
  win.removeMenu()
  win.once("ready-to-show", () => win?.show())
  // Links that leave Nightscreen (IMDb, AniList) open in the normal browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url)
    return { action: "deny" }
  })
  win.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith(baseUrl())) {
      event.preventDefault()
      if (/^https?:/.test(url)) void shell.openExternal(url)
    }
  })
  // Keep running in the tray when the window is closed.
  win.on("close", (event) => {
    if (!quitting && tray) {
      event.preventDefault()
      win?.hide()
      if (IS_MAC) app.dock?.hide()
    }
  })
  void win.loadURL(baseUrl())
}

/** The app's own window never needs the PIN. */
function trustOwnWindow() {
  const { session } = require("electron")
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: [`http://127.0.0.1:${port}/*`] },
    (details, callback) => {
      const token = internalToken()
      if (token) details.requestHeaders["X-Nightscreen-Token"] = token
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

function startsAtLogin() {
  if (process.platform !== "linux") return app.getLoginItemSettings().openAtLogin
  return fs.existsSync(autostartFile())
}

/** @param {boolean} on */
function setStartAtLogin(on) {
  if (process.platform !== "linux") {
    // Windows passes --hidden; macOS reports wasOpenedAtLogin instead (see startHidden).
    app.setLoginItemSettings({ openAtLogin: on, args: ["--hidden"] })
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

/** @param {string} action */
async function tv(action) {
  try {
    const res = await api("/api/tv", { method: "POST", body: JSON.stringify({ action }) })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`)
    lastStatus = body
  } catch (err) {
    dialog.showErrorBox(APP_NAME, err instanceof Error ? err.message : String(err))
  }
  refreshTray()
}

async function pollStatus() {
  try {
    const res = await api("/api/status")
    if (res.ok) lastStatus = await res.json()
  } catch {
    // Keep the last known state.
  }
  refreshTray()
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
  return `${np.showName} · S${np.season}E${np.episode}`
}

function refreshTray() {
  if (!tray) return
  const running = !!lastStatus?.runtime?.running
  const remotes = lanAddresses().map((ip) => `http://${ip}:${port}/remote`)
  /** @type {Electron.MenuItemConstructorOptions[]} */
  const template = [
    { label: nowPlayingLabel(), enabled: false },
    { type: "separator" },
    running
      ? { label: "Stop TV", click: () => void tv("stop") }
      : { label: "Start TV", click: () => void tv("start") },
    { label: "Next episode", enabled: running, click: () => void tv("next") },
    { label: "New show", enabled: running, click: () => void tv("skip-show") },
    { type: "separator" },
    { label: "Open Nightscreen", click: () => showWindow() },
    {
      label: "Phone remote",
      submenu: remotes.length
        ? remotes.map((url) => ({ label: `Copy ${url}`, click: () => clipboard.writeText(url) }))
        : [{ label: "Not on a network", enabled: false }],
    },
    {
      label: "Start at login",
      type: "checkbox",
      checked: startsAtLogin(),
      click: (item) => setStartAtLogin(item.checked),
    },
    { type: "separator" },
    { label: "Quit Nightscreen", click: () => void quit() },
  ]
  tray.setContextMenu(Menu.buildFromTemplate(template))
  tray.setToolTip(`${APP_NAME}: ${nowPlayingLabel()}`)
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

function createTray() {
  try {
    tray = new Tray(trayImage())
  } catch {
    tray = null // No tray on this desktop: closing the window quits instead.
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
  createTray()
  if (!startHidden || !tray) showWindow()
  else if (IS_MAC) app.dock?.hide()
  await pollStatus()
  setInterval(() => void pollStatus(), STATUS_POLL_MS)
}

async function quit() {
  quitting = true
  if (lastStatus?.runtime?.running) {
    await api("/api/tv", { method: "POST", body: JSON.stringify({ action: "stop" }) }).catch(() => undefined)
  }
  app.quit()
}

app.on("before-quit", () => {
  quitting = true
})

app.on("will-quit", () => {
  if (server && !server.killed) server.kill("SIGTERM")
})

// Clicking the Dock icon on a Mac brings the window back.
app.on("activate", () => showWindow())

// With a tray, closing every window keeps Nightscreen going.
app.on("window-all-closed", () => {
  if (!tray) void quit()
})
