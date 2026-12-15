// Starts `next dev` or `next start` on the address the Wi-Fi access setting
// asks for (see bind-host.cjs). Changing the setting applies on the next start.
const { spawn } = require("child_process")
const path = require("path")
const { bindHost } = require("./bind-host.cjs")

const root = path.join(__dirname, "..")
const next = path.join(root, "node_modules", "next", "dist", "bin", "next")

/**
 * Arguments for the `next` process. PORT is the listen port (3847 when it is
 * unset). The hostname follows Wi-Fi access and only changes on the next start.
 */
function nextLaunch(env, dataDir, modeArg) {
  const host = bindHost(dataDir)
  const mode = modeArg === "dev" ? "dev" : "start"
  const port = env.PORT || "3847"
  return { host, args: [next, mode, "--hostname", host, "--port", port] }
}

function start() {
  const dataDir = process.env.NIGHTSCREEN_DATA_DIR || path.join(root, "data")
  const launch = nextLaunch(process.env, dataDir, process.argv[2])
  const child = spawn(process.execPath, launch.args, {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, NIGHTSCREEN_BIND_HOST: launch.host },
  })
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal))
  child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
}

if (require.main === module) start()

module.exports = { nextLaunch }
