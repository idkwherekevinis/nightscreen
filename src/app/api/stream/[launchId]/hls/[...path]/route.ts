import { proxyHls } from "@/lib/browser-playback"
import { hostedRoute } from "@/lib/hosted-api"
import { cleanLaunchId } from "@/lib/player"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

type Params = { params: Promise<{ launchId: string; path: string[] }> }

async function handle(request: Request, { params }: Params) {
  const { launchId: raw, path } = await params
  const launchId = cleanLaunchId(raw)
  if (!launchId) return Response.json({ error: "launchId is required" }, { status: 400 })
  const file = (path ?? []).join("/")
  return proxyHls(request, launchId, file)
}

export const GET = hostedRoute<Params>(handle)
export const HEAD = hostedRoute<Params>(handle)
