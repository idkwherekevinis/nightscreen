import { restartHlsAudio } from "@/lib/browser-playback"
import { hostedRoute } from "@/lib/hosted-api"
import { cleanLaunchId } from "@/lib/player"
import { readJsonBody, rejectCrossSite } from "@/lib/request-guard"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** HLS audio change: restart conversion at the current position. */
export const POST = hostedRoute(async (request) => {
  const blocked = rejectCrossSite(request)
  if (blocked) return blocked
  const read = await readJsonBody(request)
  if (!read.ok) return read.response
  const body = (read.body && typeof read.body === "object" && !Array.isArray(read.body) ? read.body : {}) as {
    launchId?: unknown
    audioTrack?: unknown
  }
  const launchId = cleanLaunchId(body.launchId)
  if (!launchId) return Response.json({ error: "launchId is required" }, { status: 400 })
  if (typeof body.audioTrack !== "string" || !/^\d+$/.test(body.audioTrack)) {
    return Response.json({ error: "audioTrack must be a track id" }, { status: 400 })
  }
  try {
    return Response.json(await restartHlsAudio(launchId, body.audioTrack))
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err ? String((err as { code: unknown }).code) : "hls_failed"
    const status = err && typeof err === "object" && "status" in err ? Number((err as { status: unknown }).status) : 502
    const message = err instanceof Error ? err.message : "Audio restart failed"
    return Response.json({ error: message, code }, { status: Number.isFinite(status) ? status : 502 })
  }
})
