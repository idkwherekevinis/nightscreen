import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "crypto"
import fs from "fs"
import path from "path"
import { hostnameFromHeader } from "@/lib/lan"
import { dataPath } from "@/lib/paths"

/** Cookie set after the PIN is entered. */
export const ACCESS_COOKIE = "ns_access"
/** Header the mpv wrapper sends so auto-advance works with a PIN set. */
export const TOKEN_HEADER = "x-nightscreen-token"

const TOKEN_PATH = dataPath(".internal-token")

const ACCESS_PATH = dataPath("access.json")

/** A PIN is stored only as a salted scrypt hash. */
export type PinCredential = { salt: string; hash: string }

/**
 * Whether other devices on the network may reach the panel, and the PIN they
 * need. The default is closed: loopback only, no PIN.
 */
export type AccessConfig = { lan: boolean; pin: PinCredential | null }

export const MIN_PIN_LENGTH = 4
export const MAX_PIN_LENGTH = 64

const HEX = /^[a-f0-9]+$/

function isCredential(value: unknown): value is PinCredential {
  const c = value as Partial<PinCredential> | null
  return (
    !!c && typeof c.salt === "string" && HEX.test(c.salt) && typeof c.hash === "string" && HEX.test(c.hash)
  )
}

/** Read from disk each time: the server and the proxy don't share memory. */
export function readAccess(): AccessConfig {
  try {
    const raw = JSON.parse(fs.readFileSync(ACCESS_PATH, "utf8")) as Partial<AccessConfig> | null
    const pin = isCredential(raw?.pin) ? raw.pin : null
    // Wi-Fi access without a PIN is never valid, even in a hand-edited file.
    return { lan: raw?.lan === true && pin !== null, pin }
  } catch {
    return { lan: false, pin: null }
  }
}

export function writeAccess(config: AccessConfig) {
  fs.mkdirSync(path.dirname(ACCESS_PATH), { recursive: true })
  const tmp = `${ACCESS_PATH}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(config), { mode: 0o600 })
  fs.renameSync(tmp, ACCESS_PATH)
}

/** The wrong shape for a PIN, as a message for the person typing it; null when fine. */
export function pinProblem(pin: string): string | null {
  return pin.length < MIN_PIN_LENGTH || pin.length > MAX_PIN_LENGTH
    ? `Use a PIN of ${MIN_PIN_LENGTH} to ${MAX_PIN_LENGTH} characters`
    : null
}

function scryptHex(pin: string, salt: string): string {
  return scryptSync(pin, Buffer.from(salt, "hex"), 32).toString("hex")
}

export function hashPin(pin: string): PinCredential {
  const salt = randomBytes(16).toString("hex")
  return { salt, hash: scryptHex(pin, salt) }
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

/** Changing the PIN changes this, which signs every device out. */
export function accessCookieValue(pin: PinCredential): string {
  return createHmac("sha256", internalToken())
    .update(`nightscreen-pin:${pin.salt}:${pin.hash}`)
    .digest("hex")
}

function same(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

export function pinMatches(attempt: string, pin: PinCredential): boolean {
  return same(scryptHex(attempt.trim(), pin.salt), pin.hash)
}

/** True when the header carries the internal token (desktop app, scripts). */
export function hasInternalToken(token: string | null | undefined): boolean {
  // Reading the token here also creates it, so scripts/anime finds it early.
  return !!token && same(token, internalToken())
}

const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "::1"]

/** True for localhost, 127.0.0.1 and ::1, with or without a port. */
export function isLoopbackHostHeader(host: string | null | undefined): boolean {
  const name = hostnameFromHeader(host)
  return !!name && LOOPBACK_HOSTS.includes(name)
}

/**
 * True when this server was launched listening on more than loopback. The bind
 * only changes on restart, so the launchers (desktop app, scripts/serve.cjs)
 * pass it in NIGHTSCREEN_BIND_HOST and the file's "lan" flag can't stand in
 * for it. Unset means a loopback-only launch (tests, mock mode).
 */
export function boundWide(): boolean {
  const host = process.env.NIGHTSCREEN_BIND_HOST
  return !!host && !LOOPBACK_HOSTS.includes(host)
}

/**
 * True when this request has to prove access. Bound wide, every request does.
 * Bound to loopback, a PIN still applies when the Host isn't a loopback name:
 * `tailscale serve` proxies https://peak.<tailnet>.ts.net to 127.0.0.1, so the
 * bind address alone would skip the PIN. Loopback Hosts keep the old rule.
 */
export function pinRequired(host?: string | null): boolean {
  if (boundWide()) return true
  if (!readAccess().pin) return false
  if (host === undefined) return false
  return !isLoopbackHostHeader(host)
}

/**
 * True when this process is bound to loopback and the Host is a loopback name
 * (every such request is from this computer), or the request carries the PIN
 * cookie or the internal token. A server still bound wide with no PIN stored
 * lets in only the internal token.
 */
export function hasAccess(input: { cookie?: string | null; token?: string | null; host?: string | null }): boolean {
  if (!pinRequired(input.host)) return true
  if (hasInternalToken(input.token)) return true
  const { pin } = readAccess()
  return !!pin && !!input.cookie && same(input.cookie, accessCookieValue(pin))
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
