import { handleHosted, rateLimited, readObjectBody } from "@/lib/hosted-api"
import type { PairingStartResponse } from "@/lib/local-api-contract"
import { MATCH_PATTERN, startPairing } from "@/lib/pairing"
import { setupError } from "@/lib/setup"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export function POST(request: Request) {
  return handleHosted(request, { access: "pair" }, async ({ origin }) => {
    const body = await readObjectBody(request)
    if (body instanceof Response) return body
    const { match } = body
    if (match !== undefined && (typeof match !== "string" || !MATCH_PATTERN.test(match))) {
      return setupError("bad_request", "match is six characters from 23456789ABCDEFGHJKMNPQRSTUVWXYZ.", 400)
    }
    const started = startPairing(origin, match ?? null)
    if (!started.ok) return rateLimited(started.retryAfterSeconds)
    const response: PairingStartResponse = { id: started.id, expiresAt: started.expiresAt }
    return Response.json(response)
  })
}
