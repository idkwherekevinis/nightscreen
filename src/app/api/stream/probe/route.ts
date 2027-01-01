import { parseCapabilities, probeLaunch } from "@/lib/browser-playback"
import { hostedRoute } from "@/lib/hosted-api"
import { cleanLaunchId } from "@/lib/player"
import { readJsonBody, rejectCrossSite } from "@/lib/request-guard"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export const POST = hostedRoute(async (request) => {
  const blocked = rejectCrossSite(request)
  if (blocked) return blocked
  const read = await readJsonBody(request)
  if (!read.ok) return read.response
  const body = (read.body && typeof read.body === "object" && !Array.isArray(read.body) ? read.body : {}) as Record<
    string,
    unknown
  >
  const launchId = cleanLaunchId(body.launchId)
  if (!launchId) return Response.json({ error: "launchId is required" }, { status: 400 })
  const caps = parseCapabilities(body)
  if (!caps) {
    return Response.json(
      { error: "Send formats, videoCodecs, audioCodecs and maxAudioChannels" },
      { status: 400 },
    )
  }
  try {
    return Response.json(await probeLaunch(launchId, caps))
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err ? String((err as { code: unknown }).code) : "probe_failed"
    const status = err && typeof err === "object" && "status" in err ? Number((err as { status: unknown }).status) : 502
    const message = err instanceof Error ? err.message : "Probe failed"
    return Response.json({ error: message, code }, { status: Number.isFinite(status) ? status : 502 })
  }
})
