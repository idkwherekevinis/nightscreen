import { handleLocal, readObjectBody } from "@/lib/hosted-api"
import { approvePairing } from "@/lib/pairing"
import { setupError } from "@/lib/setup"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** The local approve card's click. Loopback Host and same origin only, never the hosted site. */
export function POST(request: Request) {
  return handleLocal(request, async () => {
    const body = await readObjectBody(request)
    if (body instanceof Response) return body
    if (typeof body.version !== "string") return setupError("bad_request", "Send JSON { version }.", 400)
    if (approvePairing(body.version) === "expired") {
      return setupError("code_expired", "Nothing is waiting for approval.", 410)
    }
    return Response.json({ approved: true })
  })
}
