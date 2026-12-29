import { handleHosted, rateLimited, readObjectBody } from "@/lib/hosted-api"
import type { PairingStartResponse } from "@/lib/local-api-contract"
import { startPairing } from "@/lib/pairing"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export function POST(request: Request) {
  return handleHosted(request, { access: "pair" }, async ({ origin }) => {
    const body = await readObjectBody(request)
    if (body instanceof Response) return body
    const started = startPairing(origin)
    if (!started.ok) return rateLimited(started.retryAfterSeconds)
    const response: PairingStartResponse = { id: started.id, expiresAt: started.expiresAt }
    return Response.json(response)
  })
}
