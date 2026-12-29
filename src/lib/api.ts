import type { LocalApiErrorCode } from "./local-api-contract"

export type ApiTransport = (path: string, init?: RequestInit) => Promise<Response>

let transport: ApiTransport = (path, init) => fetch(path, init)

/** The hosted site swaps in a transport that talks to Nightscreen on this computer. */
export function setApiTransport(next: ApiTransport) {
  transport = next
}

/** Every UI request to Nightscreen. On the local pages this is plain fetch. */
export const apiFetch: ApiTransport = (path, init) => transport(path, init)

export type ApiError = {
  code?: LocalApiErrorCode
  message: string
  retryAfterSeconds?: number
  details?: unknown
}

/** Reads {error: {code, message, ...}}, and the plain string older local routes send. */
export function readApiError(data: unknown): ApiError | null {
  const error = (data as { error?: unknown } | null)?.error
  if (typeof error === "string") return { message: error }
  if (!error || typeof error !== "object") return null
  const { message } = error as Partial<ApiError>
  return { ...(error as ApiError), message: typeof message === "string" ? message : "" }
}

export function apiErrorMessage(data: unknown, fallback: string): string {
  return readApiError(data)?.message || fallback
}

/** The request went out and no answer came back, so nobody knows if it ran. */
export const UNCONFIRMED = "Couldn't confirm that saved."
/** The request never left this page: Nightscreen isn't connected. */
export const NOT_SENT = "Not saved yet. Nightscreen isn't connected."

/** The session banner already says these, so the page doesn't repeat them. */
export function isConnectionMessage(message: string | null): boolean {
  return message === UNCONFIRMED || message === NOT_SENT
}
