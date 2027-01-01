import {
  cleanDevice,
  deviceFromUserAgent,
  playbackStatusPayload,
  type PlaybackTarget,
} from "@/lib/browser-playback"
import { hostedRoute } from "@/lib/hosted-api"
import { setPlaybackTarget } from "@/lib/orchestrator"
import { readJsonBody, rejectCrossSite } from "@/lib/request-guard"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** Who holds playback, and the browser session phase while a launch is preparing. */
export const GET = hostedRoute(async () => {
  return Response.json(playbackStatusPayload())
})

export const POST = hostedRoute(async (request) => {
  const blocked = rejectCrossSite(request)
  if (blocked) return blocked
  const read = await readJsonBody(request)
  if (!read.ok) return read.response
  const body = (read.body && typeof read.body === "object" && !Array.isArray(read.body) ? read.body : {}) as {
    target?: unknown
    device?: unknown
  }
  if (body.target !== "mpv" && body.target !== "browser") {
    return Response.json({ error: "target must be mpv or browser" }, { status: 400 })
  }
  const sent = body.device === undefined ? undefined : cleanDevice(body.device)
  if (body.device !== undefined && !sent) {
    return Response.json({ error: "device must be a short label" }, { status: 400 })
  }
  const device = sent ?? deviceFromUserAgent(request.headers.get("user-agent"))
  await setPlaybackTarget(body.target as PlaybackTarget, device)
  return Response.json(playbackStatusPayload())
})
