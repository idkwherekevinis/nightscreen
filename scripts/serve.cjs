// Starts `next dev` or `next start` on the address the Wi-Fi access setting
// asks for (see bind-host.cjs), and starts it again on the other address when
// the setting changes, the way the desktop app rebinds its server.
const { spawn } = require("child_process")
const path = require("path")
const { bindHost } = require("./bind-host.cjs")

const root = path.join(__dirname, "..")
const next = path.join(root, "node_modules", "next", "dist", "bin", "next")

/**
 * Arguments for the `next` process. PORT is the listen port (3847 when it is
 * unset).
 */
function nextLaunch(env, host, modeArg) {
  const mode = modeArg === "dev" ? "dev" : "start"
  const port = env.PORT || "3847"
  return [next, mode, "--hostname", host, "--port", port]
}

/**
 * Runs the server and swaps it for one on the new address when Wi-Fi access
 * changes. A server that stops on its own ends this process with its exit code
 * (systemd restarts it); one stopped here to rebind does not.
 * @param {{
 *   dataDir: string,
 *   spawnNext: (host: string) => {
 *     kill: (signal: NodeJS.Signals) => unknown,
 *     on: (event: "exit", listener: (code: number | null, signal: string | null) => void) => unknown,
 *   },
 *   onExit: (code: number) => void,
 *   intervalMs?: number,
 * }} deps
 */
function supervise({ dataDir, spawnNext, onExit, intervalMs = 2000 }) {
  let host = bindHost(dataDir)
  let child = spawnNext(host)
  let rebinding = false
  let stopped = false

  function watch(current) {
    current.on("exit", (code, signal) => {
      if (rebinding && !stopped) {
        rebinding = false
        host = bindHost(dataDir)
        child = spawnNext(host)
        watch(child)
        return
      }
      clearInterval(timer)
      onExit(code ?? (signal ? 1 : 0))
    })
  }
  watch(child)

  const timer = setInterval(() => {
    if (rebinding || stopped || bindHost(dataDir) === host) return
    rebinding = true
    child.kill("SIGTERM")
  }, intervalMs)

  return {
    stop(signal) {
      stopped = true
      clearInterval(timer)
      child.kill(signal)
    },
  }
}

function start() {
  const dataDir = process.env.NIGHTSCREEN_DATA_DIR || path.join(root, "data")
  const run = supervise({
    dataDir,
    spawnNext: (host) =>
      spawn(process.execPath, nextLaunch(process.env, host, process.argv[2]), {
        cwd: root,
        stdio: "inherit",
        env: { ...process.env, NIGHTSCREEN_BIND_HOST: host },
      }),
    onExit: (code) => process.exit(code),
  })
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => run.stop(signal))
}

if (require.main === module) start()

module.exports = { nextLaunch, supervise }
