import { readJsonBody } from "@/lib/request-guard"
import { setAutostart, setupError } from "@/lib/setup"
import { handleSetup, OPTIONS as preflight } from "../handler"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const OPTIONS = preflight

export async function PUT(request: Request) {
  return handleSetup(request, { mutate: true }, async () => {
    const read = await readJsonBody(request)
    if (!read.ok) return read.response
    const body = read.body as { enabled?: unknown } | null
    if (!body || typeof body.enabled !== "boolean") {
      return setupError("bad_request", "Send JSON { enabled: true } or { enabled: false }.", 400)
    }
    const autostart = await setAutostart(body.enabled)
    return Response.json({ autostart })
  })
}
