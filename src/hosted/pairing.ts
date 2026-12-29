/** Pairing by approval: show a match code, then wait for the click on localhost. */
import { readApiError, type ApiError } from "@/lib/api"
import type { HostedPairingResponse, PairingStartResponse } from "@/lib/local-api-contract"
import { API_VERSION_HEADER, CLIENT_API_VERSION, fetchLocal } from "./local-server"
import { createStore } from "./store"

export type Pairing =
  | { step: "connect"; busy: boolean }
  | { step: "waiting"; match: string; blocked: boolean }
  | { step: "limited"; until: number }
  /** Declined, replaced or expired: the server doesn't say which. */
  | { step: "ended" }
  | { step: "refused" }

const REQUEST_MS = 10_000
/** The server holds a confirm for 25 seconds. */
const CONFIRM_MS = 35_000
const AGAIN_MS = 500
const MATCH_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"

type Answer<T> = { ok: true; data: T } | { ok: false; status: number; error: ApiError | null }

export function newMatch(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(6)), (n) => MATCH_ALPHABET[n % MATCH_ALPHABET.length]).join("")
}

export function createPairing({
  base,
  onPaired,
  onUnreachable,
}: {
  base: string
  /** Settles once the dashboard is open, or the token turned out not to work. */
  onPaired: (token: string) => void | Promise<void>
  /** No answer, or the versions no longer match: look for Nightscreen again. */
  onUnreachable: () => void
}) {
  const store = createStore<Pairing>({ step: "connect", busy: false })
  let run: AbortController | null = null

  async function call<T>(path: string, body: object, ms: number, signal: AbortSignal): Promise<Answer<T> | null> {
    try {
      const res = await fetchLocal(`${base}/api/pairing/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", [API_VERSION_HEADER]: String(CLIENT_API_VERSION) },
        body: JSON.stringify(body),
        signal: AbortSignal.any([signal, AbortSignal.timeout(ms)]),
      })
      const data: unknown = await res.json().catch(() => null)
      return res.ok ? { ok: true, data: data as T } : { ok: false, status: res.status, error: readApiError(data) }
    } catch {
      return null
    }
  }

  function unreachable() {
    store.set({ step: "connect", busy: false })
    onUnreachable()
  }

  /** The answers start and confirm share. */
  function fail(answer: Exclude<Answer<unknown>, { ok: true }>) {
    const code = answer.error?.code
    if (code === "api_incompatible") {
      unreachable()
    } else if (code === "rate_limited") {
      store.set({ step: "limited", until: Date.now() + (answer.error?.retryAfterSeconds ?? 60) * 1000 })
    } else if (code === "code_expired") {
      store.set({ step: "ended" })
    } else {
      store.set({ step: "refused" })
    }
  }

  async function approve(popup: Window | null, signal: AbortSignal) {
    const match = newMatch()
    const started = await call<PairingStartResponse>("start", { match }, REQUEST_MS, signal)
    if (signal.aborted) return popup?.close()
    if (!started?.ok) {
      popup?.close()
      return started ? fail(started) : unreachable()
    }
    const blocked = !popup || popup.closed
    if (!blocked) {
      popup.location.href = `${base}/`
      popup.focus()
    }
    store.set({ step: "waiting", match, blocked })

    for (;;) {
      const answer = await call<Partial<HostedPairingResponse>>("confirm", { id: started.data.id }, CONFIRM_MS, signal)
      if (signal.aborted) return
      if (!answer) return unreachable()
      if (!answer.ok) return fail(answer)
      const token = answer.data?.token
      if (token) {
        await onPaired(token)
        // Only seen if the token didn't open the dashboard after all.
        store.set({ step: "connect", busy: false })
        return
      }
      // A server that is shutting down answers 202 at once.
      await new Promise((resolve) => setTimeout(resolve, AGAIN_MS))
      if (signal.aborted) return
    }
  }

  return {
    store,
    /** Only ever from a click: the browser blocks the popup otherwise. */
    async start() {
      const now = store.get()
      if (now.step === "waiting" || (now.step === "connect" && now.busy)) return
      store.set({ step: "connect", busy: true })
      // Opened before any await, or the click is lost. Blank for now: localhost
      // sends an already paired browser away when nothing is pending. It keeps
      // its opener so that it can close itself.
      const popup = window.open("about:blank", "nightscreen-approve", "popup,width=420,height=560")
      run = new AbortController()
      await approve(popup, run.signal)
    },
    stop() {
      run?.abort()
      const now = store.get()
      if (now.step === "waiting" || (now.step === "connect" && now.busy)) {
        store.set({ step: "connect", busy: false })
      }
    },
  }
}

export type PairingController = ReturnType<typeof createPairing>
