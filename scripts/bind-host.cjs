// Whether Wi-Fi access is on, and so which address the server listens on.
// Shared by the desktop app and serve.cjs. src/lib/access.ts reads the same
// file and has to agree on what counts as "on": lan true and a PIN stored.
const fs = require("fs")
const path = require("path")

function lanEnabled(dataDir) {
  try {
    const config = JSON.parse(fs.readFileSync(path.join(dataDir, "access.json"), "utf8"))
    return config?.lan === true && typeof config.pin?.salt === "string" && typeof config.pin?.hash === "string"
  } catch {
    return false
  }
}

/** Loopback unless Wi-Fi access is on, so a fresh install is closed. */
function bindHost(dataDir) {
  return lanEnabled(dataDir) ? "0.0.0.0" : "127.0.0.1"
}

module.exports = { lanEnabled, bindHost }
