import { handleLocal } from "@/lib/hosted-api"
import { pairingToken } from "@/lib/setup"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export function GET(request: Request) {
  return handleLocal(request, () => Response.json({ token: pairingToken() }))
}
