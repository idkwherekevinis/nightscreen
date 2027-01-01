import { serveLocalFile } from "@/lib/browser-playback"
import { hostedRoute } from "@/lib/hosted-api"
import { cleanLaunchId } from "@/lib/player"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

type Params = { params: Promise<{ launchId: string }> }

async function handle(request: Request, { params }: Params) {
  const { launchId: raw } = await params
  const launchId = cleanLaunchId(raw)
  if (!launchId) return Response.json({ error: "launchId is required" }, { status: 400 })
  // The client never names a path: only the file recorded for this launch.
  return serveLocalFile(request, launchId)
}

export const GET = hostedRoute<Params>(handle)
export const HEAD = hostedRoute<Params>(handle)
