/**
 * In the browser: when the server answers 401 (a PIN is set and this device's
 * unlock has gone, for example because the PIN changed), go to the PIN page
 * rather than keep showing stale state. Returns true when it redirected.
 */
export function goToUnlockIfLocked(res: Response): boolean {
  if (res.status !== 401 || typeof window === "undefined") return false
  // A full page load, so nothing from the locked session lingers.
  const unlock = new URL("/unlock", window.location.origin)
  unlock.searchParams.set("next", window.location.pathname + window.location.search)
  window.location.assign(unlock.toString())
  return true
}

const SAME_ORIGIN = "http://nightscreen.invalid"

/**
 * Where to go after the PIN: a path on this app, or "/". Resolving it as a
 * URL catches tricks a prefix check misses, such as "/\evil.example" or a tab
 * in "/\t/evil.example", which browsers read as another site.
 */
export function safeNextPath(next: unknown): string {
  // A repeated ?next= arrives as a list; treat it like a missing one.
  if (typeof next !== "string" || !next.startsWith("/")) return "/"
  let url: URL
  try {
    url = new URL(next, SAME_ORIGIN)
  } catch {
    return "/"
  }
  if (url.origin !== SAME_ORIGIN) return "/"
  return `${url.pathname}${url.search}${url.hash}`
}
