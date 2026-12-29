/** The local approve card: follows the server's pairing state and answers it. */
import { HOSTED_URL } from "@/hosted/screen"
import { createStore } from "@/hosted/store"
import type { PendingPairingResponse } from "@/lib/local-api-contract"

export type Card =
  | { step: "looking" }
  | { step: "idle" }
  | { step: "request"; version: string; match: string; host: string; busy: boolean; failed: boolean }
  /** Clicked; waiting for the site to collect it. */
  | { step: "approved" }
  | { step: "expired" }
  | { step: "leaving" }

const PENDING_URL = "/api/pairing/pending"
const APPROVE_URL = "/api/pairing/approve"
const WAIT_SECONDS = 25
const FIRST_RETRY_MS = 2000
const MAX_RETRY_MS = 60_000
const ANSWER_MS = 10_000
const CLOSE_MS = 300

export function cardFor(before: Card, next: PendingPairingResponse): Card {
  if (before.step === "leaving") return before
  if (next.state === "pending") {
    // Without a match there is nothing to compare, so it can't be approved.
    if (next.match === null) return { step: "idle" }
    const host = new URL(next.origin).host
    return { step: "request", version: next.version, match: next.match, host, busy: false, failed: false }
  }
  if (next.pairedBrowsers > 0 && (before.step === "looking" || next.state === "paired")) return { step: "leaving" }
  const shown = before.step === "request" || before.step === "approved" || before.step === "expired"
  return { step: next.state === "expired" && shown ? "expired" : "idle" }
}

export function createApproveCard() {
  const store = createStore<Card>({ step: "looking" })

  function receive(next: PendingPairingResponse) {
    const before = store.get()
    const card = cardFor(before, next)
    store.set(card)
    if (card.step !== "leaving" || before.step === "leaving") return
    // replace, so Back doesn't bounce straight here again.
    const leave = () => window.location.replace(HOSTED_URL)
    // Never close on load: a script may close a fresh tab, and that one is the user's.
    if (before.step === "looking") return leave()
    window.close()
    // Only runs if the browser refused to close.
    setTimeout(leave, CLOSE_MS)
  }

  async function send(url: string, init: RequestInit): Promise<number> {
    try {
      return (await fetch(url, { ...init, signal: AbortSignal.timeout(ANSWER_MS) })).status
    } catch {
      return 0
    }
  }

  function begin() {
    const card = store.get()
    if (card.step !== "request" || card.busy) return null
    store.set({ ...card, busy: true, failed: false })
    return card
  }

  /** The card for that request, unless it has since moved on. */
  function still(version: string) {
    const card = store.get()
    return card.step === "request" && card.version === version ? card : null
  }

  return {
    store,
    follow: (signal: AbortSignal) => follow(signal, receive),
    async approve() {
      const card = begin()
      if (!card) return
      const status = await send(APPROVE_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version: card.version }),
      })
      const now = still(card.version)
      if (!now) return
      if (status === 200) store.set({ step: "approved" })
      else if (status === 410) store.set({ step: "expired" })
      else store.set({ ...now, busy: false, failed: true })
    },
    async decline() {
      const card = begin()
      if (!card) return
      const status = await send(PENDING_URL, { method: "DELETE" })
      const now = still(card.version)
      // The poll can report the cancellation before the DELETE answers.
      if (!now && !(status === 200 && store.get().step === "idle")) return
      if (status === 200) {
        store.set({ step: "idle" })
        window.close()
      } else if (now) store.set({ ...now, busy: false, failed: true })
    },
  }
}

export type ApproveCardController = ReturnType<typeof createApproveCard>

/**
 * Long-polls for as long as the page is open, hidden tabs too: the visitor is
 * usually on the hosted tab when a request arrives.
 */
async function follow(signal: AbortSignal, onChange: (next: PendingPairingResponse) => void) {
  let since: string | null = null
  let seen: string | null = null
  let retry = FIRST_RETRY_MS
  while (!signal.aborted) {
    try {
      const query: string = since === null ? "" : `?since=${encodeURIComponent(since)}&wait=${WAIT_SECONDS}`
      const res = await fetch(PENDING_URL + query, {
        cache: "no-store",
        // A little longer than the server holds it, in case it never answers.
        signal: AbortSignal.any([signal, AbortSignal.timeout((WAIT_SECONDS + 10) * 1000)]),
      })
      if (!res.ok) throw new Error("No pairing here")
      const next = (await res.json()) as PendingPairingResponse
      if (signal.aborted) return
      retry = FIRST_RETRY_MS
      if (next.version !== seen) onChange(next)
      since = seen = next.version
    } catch {
      // Not running, or too old to pair: ask less and less often.
      since = null
      await waitOrReturn(retry)
      retry = Math.min(retry * 2, MAX_RETRY_MS)
    }
  }
}

/** Waits, but no longer than until someone comes back to this tab. */
function waitOrReturn(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      document.removeEventListener("visibilitychange", onVisible)
      resolve()
    }
    const onVisible = () => {
      if (!document.hidden) done()
    }
    const timer = setTimeout(done, ms)
    document.addEventListener("visibilitychange", onVisible)
  })
}
