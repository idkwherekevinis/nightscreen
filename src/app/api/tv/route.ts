import { clientStore } from "@/lib/client-store"
import { rejectCrossSite } from "@/lib/request-guard"
import { cleanLaunchId } from "@/lib/player"
import {
  NotPlayingError,
  advance,
  notThisOne,
  playerClosed,
  playerEnded,
  playerFailed,
  replayCurrent,
  setSleepTimer,
  startTv,
  stopTv,
} from "@/lib/orchestrator"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

type Action =
  | "start"
  | "stop"
  | "next"
  | "skip-show"
  | "replay"
  | "ended"
  | "closed"
  | "failed"
  | "sleep"
  | "skip"
  | "never"
  | "drop-show"

export async function POST(request: Request) {
  const blocked = rejectCrossSite(request)
  if (blocked) return blocked
  const body = ((await request.json().catch(() => null)) ?? {}) as {
    action?: Action
    /** For "sleep": minutes, "episode", or null for off. */
    value?: unknown
    /** For "closed": seconds into the episode and its length (-1: unknown). */
    position?: unknown
    duration?: unknown
    /** For "ended", "closed", "failed" and "Not this one": which launch it is about. */
    launchId?: unknown
    /** For "failed": mpv's exit code. */
    code?: unknown
    /**
     * For "skip", "never" and "drop-show": the episode the button was showing.
     * launchId (above) names that very launch, so a reopened episode counts as changed.
     */
    episodeId?: unknown
  }
  const action = body.action
  const launchId = cleanLaunchId(body.launchId)

  try {
    switch (action) {
      case "start":
        return json(await startTv())
      case "stop":
        return json(await stopTv())
      case "next":
        return json(await advance("next"))
      case "skip-show":
        return json(await advance("skip-show"))
      case "skip":
      case "never":
      case "drop-show": {
        // "Not this one". The episode id is optional (older clients), but
        // must be a plain id when given.
        const episodeId = body.episodeId
        if (episodeId !== undefined && (typeof episodeId !== "string" || !/^[\w:.-]{1,80}$/.test(episodeId))) {
          return Response.json({ error: "episodeId must be an episode id" }, { status: 400 })
        }
        return json(await notThisOne(action, episodeId, launchId))
      }
      case "ended":
        // mpv finished cleanly — hop using warm show prefetch when available
        return json(await playerEnded(launchId))
      case "closed":
        // The player was closed by hand: stop and remember the spot.
        return json(
          await playerClosed(
            {
              position: seconds(body.position),
              duration: seconds(body.duration),
            },
            launchId,
          ),
        )
      case "failed":
        // mpv couldn't open the stream: skip ahead now.
        return json(
          await playerFailed(launchId, typeof body.code === "number" ? body.code : undefined),
        )
      case "sleep": {
        const value = body.value
        if (value !== null && value !== "episode" && typeof value !== "number") {
          return Response.json(
            { error: 'Sleep value must be minutes, "episode" or null' },
            { status: 400 },
          )
        }
        return json(await setSleepTimer(value))
      }
      case "replay":
        return json(await replayCurrent())
      default:
        return Response.json({ error: "Unknown action" }, { status: 400 })
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : "TV action failed"
    // 409: the screen changed under the button; the client just refreshes.
    return Response.json({ error: message }, { status: err instanceof NotPlayingError ? 409 : 400 })
  }
}

/** Every action answers with the store as the panel sees it (see clientStore). */
function json(store: object) {
  return Response.json(clientStore(store))
}

function seconds(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null
}
