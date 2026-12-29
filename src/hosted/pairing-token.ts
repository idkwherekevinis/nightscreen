import { DEFAULT_PORT, portOf } from "./local-server"

const KEY = "nightscreen.hosted-pairing-token"

/**
 * The pairing token, one per port. A token is only ever sent to the port that
 * issued it: another program can hold a port Nightscreen used before.
 */
const memory = new Map<string, string>()

export function tokenKey(base: string): string {
  const port = portOf(base)
  return port === DEFAULT_PORT ? KEY : `${KEY}:${port}`
}

export const isTokenKey = (key: string | null) => key === null || key.startsWith(KEY)

export function readToken(base: string): string | null {
  const key = tokenKey(base)
  try {
    return localStorage.getItem(key) ?? memory.get(key) ?? null
  } catch {
    return memory.get(key) ?? null
  }
}

/** False when the browser won't keep it: it then lasts as long as this tab. */
export function saveToken(base: string, token: string): boolean {
  const key = tokenKey(base)
  try {
    localStorage.setItem(key, token)
    memory.delete(key)
    return true
  } catch {
    memory.set(key, token)
    return false
  }
}

export function forgetToken(base: string) {
  const key = tokenKey(base)
  memory.delete(key)
  try {
    localStorage.removeItem(key)
  } catch {
    // Nothing was stored.
  }
}
