import { autostartStatus, setupOs, streamStatus, tailscaleStatus } from "@/lib/setup"
import type { SetupStatus } from "@/lib/setup-contract"
import { handleSetup, OPTIONS as preflight } from "../handler"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const OPTIONS = preflight

export async function GET(request: Request) {
  return handleSetup(request, { mutate: false }, async () => {
    const [stremio, autostart, tailscale] = await Promise.all([
      streamStatus(),
      autostartStatus(),
      tailscaleStatus(),
    ])
    const body: SetupStatus = { os: setupOs(), stremio, autostart, tailscale }
    return Response.json(body)
  })
}
