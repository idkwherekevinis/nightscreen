import { displaysState, parseOpenOn, saveOpenOn } from "@/lib/displays"
import { hostedRoute } from "@/lib/hosted-api"
import { rejectCrossSite } from "@/lib/request-guard"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** Connected monitors and which one mpv should open on (`null` is automatic). */
export const GET = hostedRoute(async () => {
  return Response.json(await displaysState())
})

export const PUT = hostedRoute(async (request) => {
  const blocked = rejectCrossSite(request)
  if (blocked) return blocked
  const raw = (await request.json().catch(() => null)) as Record<string, unknown> | null
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || !("openOn" in raw)) {
    return Response.json({ error: "Expected a JSON object with openOn" }, { status: 400 })
  }
  const parsed = parseOpenOn(raw.openOn)
  if (!parsed.ok) {
    return Response.json({ error: "openOn must be a display id or null" }, { status: 400 })
  }
  return Response.json(await saveOpenOn(parsed.openOn))
})
