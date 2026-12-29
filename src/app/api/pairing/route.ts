import { handleHosted, handleLocal } from "@/lib/hosted-api"
import { revokeAll, revokeToken } from "@/lib/hosted-pairings"
import type { RevokePairingResponse } from "@/lib/local-api-contract"
import { cancelPairing } from "@/lib/pairing"
import { hostedOrigin, rotatePairingToken } from "@/lib/setup"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const revoked = (count: number) => Response.json({ revoked: count } satisfies RevokePairingResponse)

export function DELETE(request: Request) {
  if (hostedOrigin(request)) {
    return handleHosted(request, { access: "token" }, ({ origin, token }) => {
      revokeToken(token, origin)
      return revoked(1)
    })
  }
  return handleLocal(request, () => {
    const count = revokeAll()
    cancelPairing()
    rotatePairingToken()
    return revoked(count)
  })
}
