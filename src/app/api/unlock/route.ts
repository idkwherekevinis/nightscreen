import {
  ACCESS_COOKIE,
  accessCookieValue,
  accessPin,
  pinMatches,
  recordFailure,
  resetFailures,
  retryAfterSeconds,
} from "@/lib/access"
import { rejectCrossSite } from "@/lib/request-guard"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const ONE_YEAR = 365 * 24 * 60 * 60

export async function POST(request: Request) {
  const blocked = rejectCrossSite(request)
  if (blocked) return blocked
  const pin = accessPin()
  if (!pin) return Response.json({ ok: true })

  const wait = retryAfterSeconds()
  if (wait > 0) {
    return Response.json(
      { error: `Too many wrong tries. Try again in ${wait} seconds.` },
      { status: 429, headers: { "Retry-After": String(wait) } },
    )
  }
  const body = (await request.json().catch(() => null)) as { pin?: unknown } | null
  const attempt = typeof body?.pin === "string" ? body.pin.slice(0, 64) : ""
  if (!attempt || !pinMatches(attempt, pin)) {
    recordFailure()
    return Response.json({ error: "That PIN isn't right" }, { status: 401 })
  }
  resetFailures()
  const headers = new Headers({ "Content-Type": "application/json" })
  headers.append(
    "Set-Cookie",
    `${ACCESS_COOKIE}=${accessCookieValue(pin)}; Path=/; Max-Age=${ONE_YEAR}; HttpOnly; SameSite=Strict`,
  )
  return new Response(JSON.stringify({ ok: true }), { headers })
}
