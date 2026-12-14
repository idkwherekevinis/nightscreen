import fs from "fs"
import path from "path"
import { dataPath } from "@/lib/paths"

const LOG_PATH = dataPath("nightscreen.log")
/** Nightscreen runs for weeks; keep the log to about this size plus one old copy. */
const MAX_LOG_BYTES = 5 * 1024 * 1024
const CHECK_EVERY = 200
let writesSinceCheck = CHECK_EVERY
let modeFixed = false

/**
 * The log names shows, files and addon hosts, so only this user may read it.
 * A log made by an older version (0644) is tightened once per run.
 */
function tightenOnce() {
  if (modeFixed) return
  modeFixed = true
  try {
    fs.chmodSync(LOG_PATH, 0o600)
  } catch {
    // Not there yet; appendFileSync creates it with 0600.
  }
}

function rotateIfLarge() {
  if (++writesSinceCheck < CHECK_EVERY) return
  writesSinceCheck = 0
  try {
    if (fs.statSync(LOG_PATH).size > MAX_LOG_BYTES) {
      fs.renameSync(LOG_PATH, `${LOG_PATH}.1`)
    }
  } catch {
    // No log yet, or another process rotated it first.
  }
}

export function logEvent(scope: string, message: string, extra?: unknown): void {
  const entry = {
    t: new Date().toISOString(),
    scope,
    message,
    ...(extra === undefined ? {} : { extra }),
  }
  const line = JSON.stringify(entry)
  console.log(`[nightscreen] ${scope}: ${message}`)
  try {
    // The mode only applies when the folder is new; an existing data folder
    // (a checkout's data/) keeps its own.
    fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true, mode: 0o700 })
    rotateIfLarge()
    tightenOnce()
    fs.appendFileSync(LOG_PATH, `${line}\n`, { mode: 0o600 })
  } catch (err) {
    console.error("[nightscreen] log write failed", err)
  }
}
