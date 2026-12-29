import { handleLocal } from "@/lib/hosted-api"
import { cancelPairing, waitForPairing } from "@/lib/pairing"
import { setupError } from "@/lib/setup"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export function GET(request: Request) {
  return handleLocal(request, async () => {
    const query = new URL(request.url).searchParams
    const raw = query.get("wait")
    const wait = raw === null ? 25 : raw.trim() ? Number(raw) : Number.NaN
    if (!(wait >= 0 && wait <= 25)) return setupError("bad_request", "wait is a number of seconds from 0 to 25.", 400)
    const state = await waitForPairing(query.get("since"), wait * 1000, request.signal)
    // On a kept-alive connection the dashboard's next poll would hold up a server shutdown.
    return Response.json(state, { headers: { Connection: "close" } })
  })
}

export function DELETE(request: Request) {
  return handleLocal(request, () => Response.json(cancelPairing()))
}
