import { randomBytes, randomInt } from "crypto"
import { activePairings, issueToken } from "@/lib/hosted-pairings"
import type { PendingPairingResponse } from "@/lib/local-api-contract"
import { showText } from "@/lib/mpv-ipc"
import { tokensMatch } from "@/lib/setup"

const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"
const CODE_TTL_MS = 120_000
const WINDOW_MS = 10 * 60_000
const MAX_STARTS = 5
const MAX_CONFIRMS = 10
const MAX_FAILURES = 5

type Attempt = { id: string; code: string; origin: string; expiresAt: number; failures: number }
type Ended = "idle" | "paired" | "cancelled" | "expired"

type State = {
  prefix: string
  seq: number
  pending: Attempt | null
  ended: Ended
  starts: number[]
  confirms: number[]
  timer: ReturnType<typeof setTimeout> | undefined
  waiters: Set<() => void>
  shuttingDown: boolean
}

const shared = globalThis as typeof globalThis & { __nightscreenPairing?: State }

function state(): State {
  if (shared.__nightscreenPairing) return shared.__nightscreenPairing
  const created: State = {
    prefix: randomBytes(4).toString("hex"),
    seq: 0,
    pending: null,
    ended: "idle",
    starts: [],
    confirms: [],
    timer: undefined,
    waiters: new Set(),
    shuttingDown: false,
  }
  shared.__nightscreenPairing = created
  // Next waits for open requests before it exits, so release held polls on shutdown.
  const release = () => {
    created.shuttingDown = true
    wake(created)
  }
  process.once("SIGTERM", release)
  process.once("SIGINT", release)
  return created
}

function wake(s: State) {
  for (const done of [...s.waiters]) done()
}

function transition(next: Attempt | Ended) {
  const s = state()
  clearTimeout(s.timer)
  if (typeof next === "string") {
    s.pending = null
    s.ended = next
  } else {
    s.pending = next
    s.timer = setTimeout(() => transition("expired"), next.expiresAt - Date.now())
    s.timer.unref()
  }
  s.seq += 1
  wake(s)
}

/** Timers stall while a laptop sleeps, so expiry is also checked on use. */
function expireOverdue() {
  const { pending } = state()
  if (pending && Date.now() >= pending.expiresAt) transition("expired")
}

function take(used: number[], max: number): number {
  const now = Date.now()
  while (used.length && used[0]! <= now - WINDOW_MS) used.shift()
  if (used.length >= max) return Math.max(1, Math.ceil((used[0]! + WINDOW_MS - now) / 1000))
  used.push(now)
  return 0
}

export function startPairing(
  origin: string,
): { ok: true; id: string; expiresAt: string } | { ok: false; retryAfterSeconds: number } {
  const wait = take(state().starts, MAX_STARTS)
  if (wait) return { ok: false, retryAfterSeconds: wait }
  const code = Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("")
  const id = randomBytes(24).toString("hex")
  const expiresAt = Date.now() + CODE_TTL_MS
  transition({ id, code, origin, expiresAt, failures: 0 })
  showText(`Nightscreen pairing code: ${code.slice(0, 3)} ${code.slice(3)}`, CODE_TTL_MS).catch(() => {
  })
  return { ok: true, id, expiresAt: new Date(expiresAt).toISOString() }
}

type ConfirmResult =
  | { result: "paired"; token: string }
  | { result: "mismatch" | "expired" }
  | { result: "rate_limited"; retryAfterSeconds: number }

/** Must stay synchronous from check to consume, so only one of two concurrent confirms can win. */
export function confirmPairing(input: { id: string; code: string }, origin: string): ConfirmResult {
  const wait = take(state().confirms, MAX_CONFIRMS)
  if (wait) return { result: "rate_limited", retryAfterSeconds: wait }
  expireOverdue()
  const { pending } = state()
  if (!pending || pending.id !== input.id || pending.origin !== origin) return { result: "expired" }
  if (!tokensMatch(input.code.replace(/[\s-]/g, "").toUpperCase(), pending.code)) {
    pending.failures += 1
    if (pending.failures < MAX_FAILURES) return { result: "mismatch" }
    transition("cancelled")
    return { result: "rate_limited", retryAfterSeconds: 60 }
  }
  const token = issueToken(origin)
  transition("paired")
  return { result: "paired", token }
}

export function pendingPairing(): PendingPairingResponse {
  expireOverdue()
  const { prefix, seq, pending, ended } = state()
  const version = `${prefix}-${seq}`
  const pairedBrowsers = activePairings()
  if (!pending) return { version, state: ended, pairedBrowsers }
  const { code, origin, expiresAt } = pending
  return { version, state: "pending", code, expiresAt: new Date(expiresAt).toISOString(), origin, pairedBrowsers }
}

export function cancelPairing(): PendingPairingResponse {
  expireOverdue()
  if (state().pending) transition("cancelled")
  return pendingPairing()
}

export async function waitForPairing(
  since: string | null,
  waitMs: number,
  signal: AbortSignal,
): Promise<PendingPairingResponse> {
  const s = state()
  const current = pendingPairing()
  if (current.version !== since || signal.aborted || s.shuttingDown) return current
  await new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer)
      s.waiters.delete(done)
      signal.removeEventListener("abort", done)
      resolve()
    }
    const timer = setTimeout(done, waitMs)
    s.waiters.add(done)
    signal.addEventListener("abort", done)
  })
  return pendingPairing()
}

export function resetPairing() {
  const s = state()
  clearTimeout(s.timer)
  wake(s)
  Object.assign(s, { seq: 0, pending: null, ended: "idle", starts: [], confirms: [], shuttingDown: false })
}
