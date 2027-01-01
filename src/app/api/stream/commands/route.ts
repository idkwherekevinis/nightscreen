import { currentBrowserLaunch, takeBrowserCommands } from "@/lib/browser-playback"
import { hostedRoute } from "@/lib/hosted-api"
import { cleanLaunchId } from "@/lib/player"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** Commands the phone remote queued for the browser session. */
export const GET = hostedRoute(async (request) => {
  const url = new URL(request.url)
  const launchId = cleanLaunchId(url.searchParams.get("launchId"))
  if (!launchId) return Response.json({ error: "launchId is required" }, { status: 400 })
  const current = currentBrowserLaunch()
  if (!current || current.launchId !== launchId) {
    return Response.json({ error: "That launch is no longer playing" }, { status: 409 })
  }
  const after = Number(url.searchParams.get("after") ?? "0")
  const afterSeq = Number.isInteger(after) && after >= 0 ? after : 0
  return Response.json({ commands: takeBrowserCommands(afterSeq) })
})
