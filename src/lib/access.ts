import { createHmac, randomBytes, timingSafeEqual } from "crypto"
import fs from "fs"
import path from "path"
import { dataPath } from "@/lib/paths"

/** Cookie set after the PIN is entered. */
export const ACCESS_COOKIE = "ns_access"
/** Header the mpv wrapper sends so auto-advance works with a PIN set. */
export const TOKEN_HEADER = "x-nightscreen-token"

const TOKEN_PATH = dataPath(".internal-token")

/** Shorter PINs still work, but a warning says they're easy to guess. */
const RECOMMENDED_PIN_LENGTH = 6
let warnedShortPin = false

/** The PIN from NIGHTSCREEN_PIN, or null when access is open (the default). */
export function accessPin(): string | null {
  const pin = process.env.NIGHTSCREEN_PIN?.trim()
  if (pin && pin.length < RECOMMENDED_PIN_LENGTH && !warnedShortPin) {
    warnedShortPin = true
    console.warn(
      `[nightscreen] NIGHTSCREEN_PIN is shorter than ${RECOMMENDED_PIN_LENGTH} characters; a longer one is much harder to guess.`,
    )
  }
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

/** True when the header carries the internal token (desktop app, scripts). */
export function hasInternalToken(token: string | null | undefined): boolean {
  // Reading the token here also creates it, so scripts/anime finds it early.
  return !!token && same(token, internalToken())
}

/** True when no PIN is set, or the request carries the cookie or the internal token. */
export function hasAccess(input: { cookie?: string | null; token?: string | null }): boolean {
  const pin = accessPin()
  if (!pin) return true
  if (hasInternalToken(input.token)) return true
  return !!input.cookie && same(input.cookie, accessCookieValue(pin))
}

// ---- Wrong-PIN slowdown ------------------------------------------------------
//
// Route handlers get no socket address, and X-Forwarded-For is whatever the
// client sends (Next only fills it in when it's missing), so there's no
// trustworthy per-device key. One limiter covers every device instead: five
// free tries, then a wait that doubles with each further wrong PIN, up to an
// hour. A 4-digit PIN then takes months to guess. The desktop window and the
// scripts carry the internal token and never go through this.

const FREE_FAILURES = 5
const BASE_LOCK_MS = 60_000
const MAX_LOCK_MS = 60 * 60_000
/** A streak of wrong PINs is forgotten after a quiet day. */
const FORGET_AFTER_MS = 24 * 60 * 60_000

let streak = 0
let lastFailure = 0

function lockMs(count: number): number {
  if (count < FREE_FAILURES) return 0
  return Math.min(BASE_LOCK_MS * 2 ** (count - FREE_FAILURES), MAX_LOCK_MS)
}

function forgetOld(now: number) {
  if (streak > 0 && now - lastFailure >= FORGET_AFTER_MS) streak = 0
}

/** Seconds to wait before another try, or 0 when a try is allowed. */
export function retryAfterSeconds(now = Date.now()): number {
  forgetOld(now)
  const until = lastFailure + lockMs(streak)
  return until > now ? Math.ceil((until - now) / 1000) : 0
}

export function recordFailure(now = Date.now()) {
  forgetOld(now)
  streak += 1
  lastFailure = now
}

/**
 * Check and count a try in one synchronous step, before the request body is
 * read. Counting it as wrong up front means a burst of requests that hold
 * their bodies open can't all pass the check; a right PIN clears it after.
 * Returns the seconds to wait, or 0 when this try may go ahead.
 */
export function reserveAttempt(now = Date.now()): number {
  const wait = retryAfterSeconds(now)
  if (wait > 0) return wait
  recordFailure(now)
  return 0
}

export function resetFailures() {
  streak = 0
  lastFailure = 0
}
