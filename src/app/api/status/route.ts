import { playbackStatusPayload } from "@/lib/browser-playback"
import { clientStore } from "@/lib/client-store"
import { hostedRoute } from "@/lib/hosted-api"
import { remoteUrls } from "@/lib/lan"
import type { ClientStore, HostedStatus } from "@/lib/local-api-contract"
import { appRoot } from "@/lib/paths"
import { resumeIfScreenWoke } from "@/lib/screen"
import { readStore } from "@/lib/store"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export const GET = hostedRoute(async (_request, _context, hosted) => {
  // Playback Screen off paused resumes once the screen is back, even if input at the desk woke it.
  await resumeIfScreenWoke().catch(() => undefined)
  // Without the play history, and with addon URLs redacted (they can hold debrid keys).
  // clientStore redacts the sources but its type still says raw rows.
  const status = clientStore(await readStore()) as ClientStore
  const playback = playbackStatusPayload()
  if (!hosted) return Response.json({ ...status, playback })
  // What the local dashboard page reads on the server, and where to run manual updates.
  return Response.json({
    ...status,
    playback,
    remoteUrls: remoteUrls(),
    installDir: process.env.NIGHTSCREEN_DESKTOP === "1" ? null : appRoot(),
  } satisfies HostedStatus)
})
