import { handleHosted } from "@/lib/hosted-api"
import type { WriteReceipt } from "@/lib/local-api-contract"
import { setupError } from "@/lib/setup"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

type Params = { params: Promise<{ key: string }> }

export function GET(request: Request, { params }: Params) {
  return handleHosted(request, { access: "token" }, async () => {
    const { key } = await params
    if (!UUID.test(key)) return setupError("bad_request", "The key must be a UUID.", 400)
    // True only while no route accepts a hosted write. Adding one needs receipts (contract section 6).
    return Response.json({ state: "not_received" } satisfies WriteReceipt)
  })
}
