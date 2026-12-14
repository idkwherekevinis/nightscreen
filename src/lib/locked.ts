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
