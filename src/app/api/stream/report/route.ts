import {
  browserReportsAllowed,
  failBrowserSession,
  noteBrowserHeartbeat,
  playbackTarget,
  takeoverPending,
} from "@/lib/browser-playback"
import { hostedRoute } from "@/lib/hosted-api"
import { playerClosed, playerEnded, playerFailed } from "@/lib/orchestrator"
import { cleanLaunchId } from "@/lib/player"
import { readJsonBody, rejectCrossSite } from "@/lib/request-guard"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

function seconds(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null
}

export const POST = hostedRoute(async (request) => {
  const blocked = rejectCrossSite(request)
  if (blocked) return blocked
  const read = await readJsonBody(request)
  if (!read.ok) return read.response
  const body = (read.body && typeof read.body === "object" && !Array.isArray(read.body) ? read.body : {}) as {
    action?: unknown
    launchId?: unknown
    position?: unknown
    duration?: unknown
    paused?: unknown
    buffering?: unknown
    volume?: unknown
  }
  const launchId = cleanLaunchId(body.launchId)
  if (!launchId) return Response.json({ error: "launchId is required" }, { status: 400 })
  if (!browserReportsAllowed()) {
    return Response.json({ error: "Playback is not in the browser" }, { status: 409 })
  }

  if (body.action === "heartbeat") {
    const position = seconds(body.position)
    if (position == null) return Response.json({ error: "position is required" }, { status: 400 })
    const ok = noteBrowserHeartbeat({
      launchId,
      position,
      duration: seconds(body.duration),
      paused: body.paused === true,
      buffering: body.buffering === true,
      volume: typeof body.volume === "number" && Number.isFinite(body.volume) ? body.volume : null,
    })
    if (!ok) return Response.json({ error: "That launch is no longer playing" }, { status: 409 })
    return Response.json({ ok: true })
  }
  if (takeoverPending()) {
    if (body.action === "failed" || body.action === "closed") {
      failBrowserSession("unsupported", "The browser could not take over")
      return Response.json({ ok: true })
    }
    return Response.json({ error: "Takeover is still preparing" }, { status: 409 })
  }
  if (playbackTarget() !== "browser") {
    return Response.json({ error: "Playback is not in the browser" }, { status: 409 })
  }
  if (body.action === "ended") {
    await playerEnded(launchId)
    return Response.json({ ok: true })
  }
  if (body.action === "failed") {
    await playerFailed(launchId)
    return Response.json({ ok: true })
  }
  if (body.action === "closed") {
    await playerClosed({ position: seconds(body.position), duration: seconds(body.duration) }, launchId)
    return Response.json({ ok: true })
  }
  return Response.json({ error: "Unknown action" }, { status: 400 })
})
