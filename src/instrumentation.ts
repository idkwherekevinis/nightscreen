export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return
  const { initOrchestrator } = await import("@/lib/orchestrator")
  await initOrchestrator()
}
