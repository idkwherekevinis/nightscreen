import { rejectCrossSite } from "@/lib/request-guard"
import { advance, replayCurrent, setSleepTimer, startTv, stopTv } from "@/lib/orchestrator"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

type Action = "start" | "stop" | "next" | "skip-show" | "replay" | "ended" | "sleep"

export async function POST(request: Request) {
  const blocked = rejectCrossSite(request)
  if (blocked) return blocked
  const body = (await request.json().catch(() => ({}))) as {
    action?: Action
    /** For "sleep": minutes, "episode", or null for off. */
    value?: unknown
  }
  const action = body.action

  try {
    switch (action) {
      case "start":
        return Response.json(await startTv())
      case "stop":
        return Response.json(await stopTv())
      case "next":
        return Response.json(await advance("next"))
      case "skip-show":
        return Response.json(await advance("skip-show"))
      case "ended":
        // mpv finished cleanly — hop using warm show prefetch when available
        return Response.json(await advance("ended"))
      case "sleep": {
        const value = body.value
        if (value !== null && value !== "episode" && typeof value !== "number") {
          return Response.json(
            { error: 'Sleep value must be minutes, "episode" or null' },
            { status: 400 },
          )
        }
        return Response.json(await setSleepTimer(value))
      }
      case "replay":
        return Response.json(await replayCurrent())
      default:
        return Response.json({ error: "Unknown action" }, { status: 400 })
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : "TV action failed"
    return Response.json({ error: message }, { status: 400 })
  }
}
