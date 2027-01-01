import {
  ACCESS_COOKIE,
  TOKEN_HEADER,
  accessCookieValue,
  hasInternalToken,
  pinMatches,
  pinRequired,
  readAccess,
  type PinCredential,
  reserveAttempt,
  resetFailures,
} from "@/lib/access"
import { readJsonBody, rejectCrossSite } from "@/lib/request-guard"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const ONE_YEAR = 365 * 24 * 60 * 60

function unlocked(pin: PinCredential): Response {
  const headers = new Headers({ "Content-Type": "application/json" })
  headers.append(
    "Set-Cookie",
    `${ACCESS_COOKIE}=${accessCookieValue(pin)}; Path=/; Max-Age=${ONE_YEAR}; HttpOnly; SameSite=Strict`,
  )
  return new Response(JSON.stringify({ ok: true }), { headers })
}

export async function POST(request: Request) {
  const blocked = rejectCrossSite(request)
  if (blocked) return blocked
  if (!pinRequired(request.headers.get("host"))) return Response.json({ ok: true })
  const { pin } = readAccess()
  if (!pin) return Response.json({ error: "Set a PIN in the Nightscreen window first" }, { status: 403 })

  // The desktop window and scripts already hold the token, so they can never
  // be locked out by someone else's wrong guesses.
  if (hasInternalToken(request.headers.get(TOKEN_HEADER))) return unlocked(pin)

  // Count the try before any await, so concurrent requests can't all slip
  // past the check while their bodies are still arriving.
  const wait = reserveAttempt()
  if (wait > 0) {
    return Response.json(
      { error: `Too many wrong tries. Try again in ${wait} seconds.` },
      { status: 429, headers: { "Retry-After": String(wait) } },
    )
  }
  const read = await readJsonBody(request)
  if (!read.ok) return read.response
  const body = read.body as { pin?: unknown } | null
  const attempt = typeof body?.pin === "string" ? body.pin.slice(0, 64) : ""
  if (!attempt || !pinMatches(attempt, pin)) {
    return Response.json({ error: "That PIN isn't right" }, { status: 401 })
  }
  resetFailures()
  return unlocked(pin)
}
