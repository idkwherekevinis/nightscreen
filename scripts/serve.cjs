// Starts `next dev` or `next start` on the address the Wi-Fi access setting
// asks for (see bind-host.cjs). Changing the setting applies on the next start.
const { spawn } = require("child_process")
const path = require("path")
const { bindHost } = require("./bind-host.cjs")

const root = path.join(__dirname, "..")
const dataDir = process.env.NIGHTSCREEN_DATA_DIR || path.join(root, "data")
const mode = process.argv[2] === "dev" ? "dev" : "start"
const next = path.join(root, "node_modules", "next", "dist", "bin", "next")

const host = bindHost(dataDir)
const child = spawn(process.execPath, [next, mode, "--hostname", host, "--port", "3847"], {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, NIGHTSCREEN_BIND_HOST: host },
})
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal))
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
