import { pairingToken, rejectForeignTokenRead, withCors } from "@/lib/setup"
import { handleSetup, OPTIONS as preflight } from "../handler"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const OPTIONS = preflight

export async function GET(request: Request) {
  return handleSetup(request, { mutate: false }, () => {
    const blocked = rejectForeignTokenRead(request)
    if (blocked) return withCors(request, blocked)
    return Response.json({ token: pairingToken() })
  })
}
