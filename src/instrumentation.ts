export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return
  // Create the token now, not on first use: the desktop window reads the file
  // once the server is up, and a missing file would lock it out for 30 s.
  const { internalToken } = await import("@/lib/access")
  internalToken()
  const { initOrchestrator } = await import("@/lib/orchestrator")
  await initOrchestrator()
  const { startLineupTimers } = await import("@/lib/lineup-timers")
  startLineupTimers()
}
