import {
  browserPlaybackState,
  enqueueBrowserCommand,
  playbackTarget,
} from "@/lib/browser-playback"
import { hostedRoute } from "@/lib/hosted-api"
import { changeVolume, getPlaybackState, seekBy, skipCurrentRange, togglePause } from "@/lib/mpv-ipc"
import { rejectCrossSite } from "@/lib/request-guard"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** Playback position, pause state and volume of the open player (null when none). */
export const GET = hostedRoute(async () => {
  if (playbackTarget() === "browser") return Response.json({ playback: browserPlaybackState() })
  return Response.json({ playback: await getPlaybackState() })
})

type Body = { action?: unknown; value?: unknown }

export const POST = hostedRoute(async (request) => {
  const blocked = rejectCrossSite(request)
  if (blocked) return blocked
  const body = ((await request.json().catch(() => null)) ?? {}) as Body
  const value = typeof body.value === "number" && Number.isFinite(body.value) ? body.value : 0

  if (playbackTarget() === "browser") {
    const playback = browserPlaybackState()
    if (!playback) return Response.json({ error: "Nothing is playing in the browser right now" }, { status: 409 })
    switch (body.action) {
      case "pause":
        enqueueBrowserCommand(playback.paused ? "play" : "pause")
        break
      case "seek":
        enqueueBrowserCommand("seek", Math.max(-600, Math.min(600, Math.round(value || 10))))
        break
      case "volume":
        enqueueBrowserCommand("volume", Math.max(-50, Math.min(50, Math.round(value || 5))))
        break
      case "skip":
        enqueueBrowserCommand("skip")
        break
      default:
        return Response.json({ error: "Unknown action" }, { status: 400 })
    }
    return Response.json({ playback: browserPlaybackState() })
  }

  try {
    switch (body.action) {
      case "pause":
        await togglePause()
        break
      case "seek":
        await seekBy(value || 10)
        break
      case "volume":
        await changeVolume(value || 5)
        break
      case "skip":
        // The opening, ending or recap playback is in (scripts/mpv-skip.lua).
        await skipCurrentRange()
        break
      default:
        return Response.json({ error: "Unknown action" }, { status: 400 })
    }
  } catch {
    return Response.json({ error: "Nothing is playing in mpv right now" }, { status: 409 })
  }
  return Response.json({ playback: await getPlaybackState() })
})
