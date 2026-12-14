import fs from "fs"
import path from "path"

const LOG_PATH = path.join(process.cwd(), "data", "nightscreen.log")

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
    fs.appendFileSync(LOG_PATH, `${line}\n`)
  } catch (err) {
    console.error("[nightscreen] log write failed", err)
  }
}
