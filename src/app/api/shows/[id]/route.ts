import { activeChannel, channelPolicy, pruneChannels } from "@/lib/channels"
import { hostedRoute } from "@/lib/hosted-api"
import { rejectCrossSite } from "@/lib/request-guard"
import { applySettingsPatch, effectiveBinge, validateSettingsPatch } from "@/lib/show-settings"
import { pruneHistory } from "@/lib/shuffle"
import { readStore, updateStore } from "@/lib/store"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

type Params = { params: Promise<{ id: string }> }

export const PATCH = hostedRoute<Params>(async (request, { params }) => {
  const blocked = rejectCrossSite(request)
  if (blocked) return blocked
  const { id } = await params
  const raw = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}
  // Per-show settings are checked strictly; enabled and weight keep their old
  // lenient handling (a wrong type is ignored), as clients rely on that.
  const settings = validateSettingsPatch(body)
  if ("error" in settings) return Response.json({ error: settings.error }, { status: 400 })

  try {
    const store = await updateStore((s) => {
      const show = s.shows.find((item) => item.id === id || item.imdbId === id)
      if (!show) throw new Error(NOT_FOUND)
      if (typeof body.enabled === "boolean") show.enabled = body.enabled
      if (typeof body.weight === "number" && body.weight >= 1) {
        show.weight = Math.min(10, Math.round(body.weight))
      }
      const invalid = applySettingsPatch(show, settings)
      if (invalid) throw new Error(invalid.error)
      // A smaller "episodes in a row" applies to the binge under way, too.
      if (s.runtime.nowPlaying?.showId === show.id && settings.bingeCount !== undefined) {
        s.runtime.bingeRemaining = Math.min(
          s.runtime.bingeRemaining,
          effectiveBinge(show, channelPolicy(s.policy, activeChannel(s))) - 1,
        )
      }
    })
    return Response.json({ shows: store.shows })
  } catch (err) {
    const message = err instanceof Error ? err.message : "Update failed"
    const status = message === NOT_FOUND ? 404 : 400
    return Response.json({ error: message }, { status })
  }
})

const NOT_FOUND = "Show not found"

export const DELETE = hostedRoute<Params>(async (request, { params }) => {
  const blocked = rejectCrossSite(request)
  if (blocked) return blocked
  const { id } = await params
  const before = await readStore()
  const exists = before.shows.some((s) => s.id === id || s.imdbId === id)
  if (!exists) {
    return Response.json({ error: "Show not found" }, { status: 404 })
  }

  const store = await updateStore((s) => {
    const removed = s.shows.find((item) => item.id === id || item.imdbId === id)
    if (removed && s.upcomingMatches) delete s.upcomingMatches[removed.id]
    s.shows = s.shows.filter((item) => item.id !== id && item.imdbId !== id)
    delete s.progress[id]
    pruneHistory(s)
    // Channels keep no ids of shows that are gone.
    pruneChannels(s)
  })

  return Response.json({ shows: store.shows })
})
