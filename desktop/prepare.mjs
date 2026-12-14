// Builds the self-contained server the desktop app runs, into dist-desktop/.
//   dist-desktop/server    Next.js standalone server with its static files
//   dist-desktop/app-root  mpv scripts and the default shelf
//   dist-desktop/server.tar.gz and server.sha256  the server as the app ships it
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")
const out = path.join(root, "dist-desktop")
const server = path.join(out, "server")
const appRoot = path.join(out, "app-root")

const run = (cmd, args) =>
  execFileSync(cmd, args, {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, NIGHTSCREEN_STANDALONE: "1" },
  })

syncDesktopVersion()

// Run Next's own script with this Node, which works the same on every system
// (Windows won't start npx.cmd without a shell).
run(process.execPath, [path.join(root, "node_modules", "next", "dist", "bin", "next"), "build"])

fs.rmSync(server, { recursive: true, force: true })
fs.rmSync(appRoot, { recursive: true, force: true })
const standalone = path.join(root, ".next", "standalone")
fs.cpSync(standalone, server, {
  recursive: true,
  verbatimSymlinks: true,
  filter: (src) => src !== path.join(standalone, "dist-desktop"),
})
fs.cpSync(path.join(root, ".next", "static"), path.join(server, ".next", "static"), { recursive: true })
if (fs.existsSync(path.join(root, "public"))) {
  fs.cpSync(path.join(root, "public"), path.join(server, "public"), { recursive: true })
}

// Next's file tracing can pull earlier desktop builds (this very folder) into
// the standalone output, which nests a copy of the server inside itself.
fs.rmSync(path.join(server, "dist-desktop"), { recursive: true, force: true })

// Image resizing is off in the desktop build (next.config.ts), so sharp isn't needed.
for (const dir of ["sharp", "@img"]) {
  fs.rmSync(path.join(server, "node_modules", dir), { recursive: true, force: true })
}

// Never ship your own state or secrets: the app keeps those in your user folder.
fs.rmSync(path.join(server, "data"), { recursive: true, force: true })
for (const name of fs.readdirSync(server)) {
  if (name.startsWith(".env")) fs.rmSync(path.join(server, name), { force: true })
}

fs.mkdirSync(path.join(appRoot, "data"), { recursive: true })
fs.cpSync(path.join(root, "scripts"), path.join(appRoot, "scripts"), { recursive: true })
fs.copyFileSync(
  path.join(root, "data", "default-shelf.json"),
  path.join(appRoot, "data", "default-shelf.json"),
)

// electron-builder leaves node_modules out of extra resources, so the server
// ships as one gzipped tar file that the app unpacks into your user folder on
// first run. Its sha256 sits next to it, so the app unpacks again whenever the
// contents change, even if the version number didn't.
const archive = path.join(out, "server.tar.gz")
fs.rmSync(path.join(out, "server.tar"), { force: true })
fs.rmSync(archive, { force: true })
execFileSync(tarCommand(), ["-czf", archive, "-C", out, "server"], {
  stdio: "inherit",
  // Keeps macOS from adding ._ metadata files to the archive.
  env: { ...process.env, COPYFILE_DISABLE: "1" },
})
const sha256 = createHash("sha256").update(fs.readFileSync(archive)).digest("hex")
fs.writeFileSync(path.join(out, "server.sha256"), `${sha256}\n`)

/**
 * The root package.json holds the one version number; the packaged app's
 * package.json (desktop/package.json) gets a copy, since electron-builder and
 * app.getVersion() read that one.
 */
function syncDesktopVersion() {
  const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"))
  const file = path.join(root, "desktop", "package.json")
  const desktop = JSON.parse(fs.readFileSync(file, "utf8"))
  if (desktop.version === version) return
  desktop.version = version
  fs.writeFileSync(file, `${JSON.stringify(desktop, null, 2)}\n`)
  console.log(`desktop/package.json version set to ${version}`)
}

/**
 * Windows' own tar (bsdtar) understands C:\ paths; the GNU tar that comes
 * with Git for Windows reads "C:" as a remote host, so name the system one.
 */
function tarCommand() {
  if (process.platform !== "win32") return "tar"
  return path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe")
}

console.log(`\nDesktop server ready in ${path.relative(root, out)}/`)
