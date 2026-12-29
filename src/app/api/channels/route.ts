import { MAX_CHANNELS, activeChannelKey, applyChannelPatch, newChannelId, validateChannelPatch } from "@/lib/channels"
import { clientStore } from "@/lib/client-store"
import { hostedRoute } from "@/lib/hosted-api"
import { logEvent } from "@/lib/log"
import { readJsonBody, rejectCrossSite } from "@/lib/request-guard"
import { readStore, updateStore } from "@/lib/store"
import type { Channel } from "@/lib/types"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** The channels and which one is on (null: Everything). /api/status carries both too. */
export async function GET() {
  const store = await readStore()
  return Response.json({ channels: store.channels ?? [], activeChannelId: activeChannelKey(store) })
}

/**
 * Make a channel: `{ name, showIds?, bingeCount?, order?, skipSpecials? }`.
 * Answers with the store as the panel sees it, plus the new `channel`.
 */
export const POST = hostedRoute(async (request) => {
  const blocked = rejectCrossSite(request)
  if (blocked) return blocked
  const read = await readJsonBody(request)
  if (!read.ok) return read.response
  const body = read.body
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json({ error: "Send the channel as a JSON object" }, { status: 400 })
  }
  let channel: Channel | null = null
  try {
    const store = await updateStore((s) => {
      const channels = s.channels ?? []
      if (channels.length >= MAX_CHANNELS) {
        throw new Error(`You can have up to ${MAX_CHANNELS} channels. Delete one first.`)
      }
      const patch = validateChannelPatch(body as Record<string, unknown>, {
        shows: s.shows,
        others: channels,
        create: true,
      })
      if ("error" in patch) throw new Error(patch.error)
      channel = applyChannelPatch({ id: newChannelId(channels), name: "", showIds: [] }, patch)
      s.channels = [...channels, channel]
    })
    const made = channel as Channel | null
    logEvent("channels", "created", { name: made?.name, shows: made?.showIds.length })
    return Response.json({ ...clientStore(store), channel: made })
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : "Couldn't make the channel" }, { status: 400 })
  }
})
