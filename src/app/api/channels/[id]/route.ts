import { activeChannelKey, applyChannelPatch, channelLabel, channelPolicy, validateChannelPatch } from "@/lib/channels"
import { clientStore } from "@/lib/client-store"
import { hostedRoute } from "@/lib/hosted-api"
import { logEvent } from "@/lib/log"
import { replanPicks } from "@/lib/orchestrator"
import { readJsonBody, rejectCrossSite } from "@/lib/request-guard"
import { effectiveBinge } from "@/lib/show-settings"
import { updateStore } from "@/lib/store"
import type { Channel } from "@/lib/types"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

type Params = { params: Promise<{ id: string }> }

const NOT_FOUND = "Channel not found"

/**
 * Rename a channel, change its shows or its overrides:
 * `{ name?, showIds?, bingeCount?, order?, skipSpecials? }`, null clears an override.
 */
export const PATCH = hostedRoute<Params>(async (request, { params }) => {
  const blocked = rejectCrossSite(request)
  if (blocked) return blocked
  const { id } = await params
  const read = await readJsonBody(request)
  if (!read.ok) return read.response
  const body = read.body
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json({ error: "Send the changes as a JSON object" }, { status: 400 })
  }
  let channel: Channel | null = null
  let active = false
  try {
    const store = await updateStore((s) => {
      const found = s.channels?.find((c) => c.id === id)
      if (!found) throw new Error(NOT_FOUND)
      const patch = validateChannelPatch(body as Record<string, unknown>, {
        shows: s.shows,
        others: (s.channels ?? []).filter((c) => c.id !== id),
      })
      if ("error" in patch) throw new Error(patch.error)
      channel = applyChannelPatch(found, patch)
      active = activeChannelKey(s) === id
      // A lower count applies to the binge under way too, as in Behavior,
      // unless the show playing has its own count.
      if (active && patch.bingeCount !== undefined) {
        const playing = s.shows.find((show) => show.id === s.runtime.nowPlaying?.showId)
        s.runtime.bingeRemaining = Math.min(
          s.runtime.bingeRemaining,
          effectiveBinge(playing, channelPolicy(s.policy, found)) - 1,
        )
      }
    })
    // What was picked ahead for this channel may no longer fit it.
    if (active) replanPicks()
    return Response.json({ ...clientStore(store), channel })
  } catch (err) {
    const message = err instanceof Error ? err.message : "Update failed"
    return Response.json({ error: message }, { status: message === NOT_FOUND ? 404 : 400 })
  }
})

/** Delete a channel. When it was the one on, picks come from Everything again. */
export const DELETE = hostedRoute<Params>(async (request, { params }) => {
  const blocked = rejectCrossSite(request)
  if (blocked) return blocked
  const { id } = await params
  let wasActive = false
  let name = ""
  try {
    const store = await updateStore((s) => {
      const found = s.channels?.find((c) => c.id === id)
      if (!found) throw new Error(NOT_FOUND)
      name = channelLabel(found)
      wasActive = activeChannelKey(s) === id
      s.channels = (s.channels ?? []).filter((c) => c.id !== id)
      if (s.lineups) s.lineups = s.lineups.filter((lineup) => lineup.channelId !== id)
      if (wasActive) {
        s.runtime.activeChannelId = null
        s.runtime.bingeRemaining = 0
        if (s.runtime.running) s.runtime.notice = `Deleted “${name}”. The next pick comes from Everything.`
      }
    })
    if (wasActive) replanPicks()
    logEvent("channels", "deleted", { name, wasActive })
    return Response.json(clientStore(store))
  } catch (err) {
    const message = err instanceof Error ? err.message : "Delete failed"
    return Response.json({ error: message }, { status: message === NOT_FOUND ? 404 : 400 })
  }
})
