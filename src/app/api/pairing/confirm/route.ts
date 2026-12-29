import { handleHosted, rateLimited, readObjectBody } from "@/lib/hosted-api"
import type { HostedPairingResponse } from "@/lib/local-api-contract"
import { claimPairing, confirmPairing } from "@/lib/pairing"
import { setupError } from "@/lib/setup"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export function POST(request: Request) {
  return handleHosted(request, { access: "pair" }, async ({ origin }) => {
    const body = await readObjectBody(request)
    if (body instanceof Response) return body
    const { id, code } = body
    if (typeof id !== "string" || (code !== undefined && typeof code !== "string")) {
      return setupError("bad_request", "Send JSON { id } or { id, code }.", 400)
    }
    if (code === undefined) {
      // Approve pairing: the click happens on localhost; hold until it does.
      const claimed = await claimPairing(id, origin, 25_000, request.signal)
      if (claimed.result === "expired") {
        return setupError("code_expired", "This pairing request is no longer valid.", 410)
      }
      if (claimed.result === "waiting") return Response.json({ state: "waiting" }, { status: 202 })
      const response: HostedPairingResponse = { token: claimed.token, expiresAt: null }
      return Response.json(response)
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
