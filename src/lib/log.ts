import fs from "fs"
import path from "path"
import { dataPath } from "@/lib/paths"

const LOG_PATH = dataPath("nightscreen.log")
/** Nightscreen runs for weeks; keep the log to about this size plus one old copy. */
const MAX_LOG_BYTES = 5 * 1024 * 1024
const CHECK_EVERY = 200
let writesSinceCheck = CHECK_EVERY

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
    fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true })
    rotateIfLarge()
    fs.appendFileSync(LOG_PATH, `${line}\n`)
  } catch (err) {
    console.error("[nightscreen] log write failed", err)
  }
}
