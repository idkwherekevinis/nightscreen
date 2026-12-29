/** Pairing by code: ask for one, then trade what the visitor types for a token. */
import { readApiError, type ApiError } from "@/lib/api"
import type { HostedPairingResponse, PairingStartResponse } from "@/lib/local-api-contract"
import { API_VERSION_HEADER, CLIENT_API_VERSION, fetchLocal } from "./local-server"
import { createStore } from "./store"

export const CODE_LENGTH = 6

export type Pairing =
  | { step: "connect"; busy: boolean }
  | {
      step: "code"
      id: string
      /** Milliseconds, from the server's ISO time. */
      expiresAt: number
      busy: boolean
      note: null | "mismatch" | "replaced"
      /** Goes up with each note, so the field reacts to a repeat of the same one. */
      tries: number
    }
  | { step: "limited"; until: number }
  | { step: "expired"; early: boolean }
  | { step: "refused" }

const REQUEST_MS = 10_000
/** Tells this site's other tabs about a newer code, which replaces theirs. */
const ATTEMPT_KEY = "nightscreen.hosted-pairing-attempt"

type Answer<T> = { ok: true; data: T } | { ok: false; status: number; error: ApiError | null }

/** Codes read the same with spaces, a hyphen or small letters. */
export function normalizeCode(text: string): string {
  return text.replace(/[\s-]/g, "").toUpperCase()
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

  async function call<T>(path: string, body: object): Promise<Answer<T> | null> {
    try {
      const res = await fetchLocal(`${base}/api/pairing/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", [API_VERSION_HEADER]: String(CLIENT_API_VERSION) },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_MS),
      })
      const data: unknown = await res.json().catch(() => null)
      return res.ok ? { ok: true, data: data as T } : { ok: false, status: res.status, error: readApiError(data) }
    } catch {
      return null
    }
  }

  /** The answers start and confirm share. */
  function fail(answer: Exclude<Answer<unknown>, { ok: true }>) {
    const code = answer.error?.code
    if (code === "api_incompatible") {
      store.set({ step: "connect", busy: false })
      onUnreachable()
    } else if (code === "rate_limited") {
      store.set({ step: "limited", until: Date.now() + (answer.error?.retryAfterSeconds ?? 60) * 1000 })
    } else if (code === "code_expired") {
      store.set({ step: "expired", early: true })
    } else {
      store.set({ step: "refused" })
    }
  }

  async function finish(token: string) {
    await onPaired(token)
    // Only seen if the token didn't open the dashboard after all.
    store.set({ step: "connect", busy: false })
  }

  function onStorage(event: StorageEvent) {
    if (event.key !== ATTEMPT_KEY || !event.newValue) return
    const now = store.get()
    if (now.step !== "code") return
    const next = JSON.parse(event.newValue) as { base: string; id: string; expiresAt: number }
    if (next.base !== base || next.id === now.id) return
    store.set({ ...now, id: next.id, expiresAt: next.expiresAt, busy: false, note: "replaced", tries: now.tries + 1 })
  }

  return {
    store,
    listen() {
      window.addEventListener("storage", onStorage)
      return () => window.removeEventListener("storage", onStorage)
    },
    /** Only ever from a click: it puts a code on the computer's screen. */
    async start() {
      const before = store.get()
      store.set({ step: "connect", busy: true })
      const answer = await call<PairingStartResponse>("start", {})
      if (!answer) {
        store.set(before.step === "connect" ? { step: "connect", busy: false } : before)
        return onUnreachable()
      }
      if (!answer.ok) return fail(answer)
      const { id } = answer.data
      const expiresAt = Date.parse(answer.data.expiresAt)
      store.set({ step: "code", id, expiresAt, busy: false, note: null, tries: 0 })
      try {
        localStorage.setItem(ATTEMPT_KEY, JSON.stringify({ base, id, expiresAt }))
      } catch {
        // Other tabs then find out when their code is refused.
      }
    },
    async confirm(text: string) {
      const now = store.get()
      if (now.step !== "code" || now.busy) return
      store.set({ ...now, busy: true, note: null })
      const answer = await call<HostedPairingResponse>("confirm", { id: now.id, code: normalizeCode(text) })
      const after = store.get()
      // A newer code arrived meanwhile, so this answer is about the old one.
      if (after.step !== "code" || after.id !== now.id) {
        if (answer?.ok) await finish(answer.data.token)
        return
      }
      if (!answer) {
        store.set({ ...now, busy: false })
        return onUnreachable()
      }
      if (answer.ok) return finish(answer.data.token)
      if (answer.error?.code === "code_mismatch") {
        return store.set({ ...now, busy: false, note: "mismatch", tries: now.tries + 1 })
      }
      fail(answer)
    },
    expire() {
      if (store.get().step === "code") store.set({ step: "expired", early: false })
    },
  }
}

export type PairingController = ReturnType<typeof createPairing>
