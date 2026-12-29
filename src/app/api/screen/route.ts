import { hostedRoute } from "@/lib/hosted-api"
import { getScreen, screenOff, screenOn } from "@/lib/screen"
import { rejectCrossSite } from "@/lib/request-guard"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** Whether the monitors are on, and whether Screen off paused playback. */
export const GET = hostedRoute(async () => {
  return Response.json(await getScreen())
})

export const POST = hostedRoute(async (request) => {
  const blocked = rejectCrossSite(request)
  if (blocked) return blocked
  const body = ((await request.json().catch(() => null)) ?? {}) as { action?: unknown }
  if (body.action !== "off" && body.action !== "on") {
    return Response.json({ error: "Unknown action" }, { status: 400 })
  }
  if (!(await getScreen()).available) {
    return Response.json({ error: "Screen control isn't available on this computer" }, { status: 409 })
  }
  try {
    return Response.json(body.action === "off" ? await screenOff() : await screenOn())
  } catch {
    return Response.json({ error: "The screen didn't respond" }, { status: 502 })
  }
})
