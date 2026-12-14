import { createHmac, randomBytes, timingSafeEqual } from "crypto"
import fs from "fs"
import path from "path"
import { dataPath } from "@/lib/paths"

/** Cookie set after the PIN is entered. */
export const ACCESS_COOKIE = "ns_access"
/** Header the mpv wrapper sends so auto-advance works with a PIN set. */
export const TOKEN_HEADER = "x-nightscreen-token"

const TOKEN_PATH = dataPath(".internal-token")

/** The PIN from NIGHTSCREEN_PIN, or null when access is open (the default). */
export function accessPin(): string | null {
  const pin = process.env.NIGHTSCREEN_PIN?.trim()
  return pin ? pin : null
}

let cachedToken: string | null = null

/**
 * A random secret kept in data/.internal-token (readable only by this user).
 * The mpv wrapper reads it to report finished episodes, and it signs the
 * access cookie, so changing the PIN or deleting the file signs everyone out.
 */
export function internalToken(): string {
  if (cachedToken) return cachedToken
  try {
    const existing = fs.readFileSync(TOKEN_PATH, "utf8").trim()
    if (/^[a-f0-9]{64}$/.test(existing)) {
      cachedToken = existing
      return existing
    }
  } catch {
    // Created below.
  }
  const token = randomBytes(32).toString("hex")
  fs.mkdirSync(path.dirname(TOKEN_PATH), { recursive: true })
  fs.writeFileSync(TOKEN_PATH, `${token}\n`, { mode: 0o600 })
  cachedToken = token
  return token
}

export function accessCookieValue(pin: string): string {
  return createHmac("sha256", internalToken()).update(`nightscreen-pin:${pin}`).digest("hex")
}

function same(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

export function pinMatches(attempt: string, pin: string): boolean {
  return same(accessCookieValue(attempt.trim()), accessCookieValue(pin))
}

/** True when no PIN is set, or the request carries the cookie or the internal token. */
export function hasAccess(input: { cookie?: string | null; token?: string | null }): boolean {
  const pin = accessPin()
  if (!pin) return true
  // Reading the token here also creates it, so scripts/anime finds it early.
  const token = internalToken()
  if (input.token && same(input.token, token)) return true
  return !!input.cookie && same(input.cookie, accessCookieValue(pin))
}

// ---- Wrong-PIN slowdown ------------------------------------------------------

const WINDOW_MS = 60_000
const MAX_FAILURES = 5
let failures: number[] = []

/** Seconds to wait before another try, or 0 when a try is allowed. */
export function retryAfterSeconds(now = Date.now()): number {
  failures = failures.filter((t) => now - t < WINDOW_MS)
  if (failures.length < MAX_FAILURES) return 0
  return Math.ceil((failures[0]! + WINDOW_MS - now) / 1000)
}

export function recordFailure(now = Date.now()) {
  failures.push(now)
}

export function resetFailures() {
  failures = []
}
