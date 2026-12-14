// Builds the self-contained server the desktop app runs, into dist-desktop/.
//   dist-desktop/server    Next.js standalone server with its static files
//   dist-desktop/app-root  mpv scripts and the default shelf
import { execFileSync } from "node:child_process"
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

// Run Next's own script with this Node, which works the same on every system
// (Windows won't start npx.cmd without a shell).
run(process.execPath, [path.join(root, "node_modules", "next", "dist", "bin", "next"), "build"])

fs.rmSync(server, { recursive: true, force: true })
fs.rmSync(appRoot, { recursive: true, force: true })
fs.cpSync(path.join(root, ".next", "standalone"), server, { recursive: true, verbatimSymlinks: true })
fs.cpSync(path.join(root, ".next", "static"), path.join(server, ".next", "static"), { recursive: true })
if (fs.existsSync(path.join(root, "public"))) {
  fs.cpSync(path.join(root, "public"), path.join(server, "public"), { recursive: true })
}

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
// ships as one tar file that the app unpacks into your user folder on first run.
fs.rmSync(path.join(out, "server.tar"), { force: true })
execFileSync(tarCommand(), ["-cf", path.join(out, "server.tar"), "-C", out, "server"], {
  stdio: "inherit",
  // Keeps macOS from adding ._ metadata files to the archive.
  env: { ...process.env, COPYFILE_DISABLE: "1" },
})

/**
 * Windows' own tar (bsdtar) understands C:\ paths; the GNU tar that comes
 * with Git for Windows reads "C:" as a remote host, so name the system one.
 */
function tarCommand() {
  if (process.platform !== "win32") return "tar"
  return path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe")
}

console.log(`\nDesktop server ready in ${path.relative(root, out)}/`)
