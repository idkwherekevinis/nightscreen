import { handleHosted, rateLimited, readObjectBody } from "@/lib/hosted-api"
import type { HostedPairingResponse } from "@/lib/local-api-contract"
import { confirmPairing } from "@/lib/pairing"
import { setupError } from "@/lib/setup"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export function POST(request: Request) {
  return handleHosted(request, { access: "pair" }, async ({ origin }) => {
    const body = await readObjectBody(request)
    if (body instanceof Response) return body
    const { id, code } = body
    if (typeof id !== "string" || typeof code !== "string") {
      return setupError("bad_request", "Send JSON { id, code }.", 400)
    }
    const confirmed = confirmPairing({ id, code }, origin)
    switch (confirmed.result) {
      case "rate_limited":
        return rateLimited(confirmed.retryAfterSeconds)
      case "expired":
        return setupError("code_expired", "This pairing code is no longer valid.", 410)
      case "mismatch":
        return setupError("code_mismatch", "That code didn't match.", 400)
      case "paired": {
        const response: HostedPairingResponse = { token: confirmed.token, expiresAt: null }
        return Response.json(response)
      }
    }
  })
}
