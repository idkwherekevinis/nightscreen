import { isChannelId, MAX_CHANNEL_SHOWS } from "@/lib/channels"
import { hostedRoute } from "@/lib/hosted-api"
import { ensureLineup, InvalidLineup, MissingChannel, saveLineup, type BatchRequest } from "@/lib/lineup"
import { readJsonBody, rejectCrossSite } from "@/lib/request-guard"
import { MAX_BINGE } from "@/lib/show-settings"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

function validBatch(value: unknown): value is BatchRequest {
  if (!value || typeof value !== "object" || !("showId" in value) || typeof value.showId !== "string") return false
  if (!("source" in value)) return false
  if (!("id" in value)) return value.source === "channel" || value.source === "shelf"
  if (value.source !== "channel" && value.source !== "shelf" && value.source !== "generated") return false
  if (typeof value.id !== "string" || !value.id || value.id.length > 80) return false
  if (!("episodeIds" in value) || !Array.isArray(value.episodeIds)) return false
  const ids = value.episodeIds
  return ids.length > 0 && ids.length <= MAX_BINGE && new Set(ids).size === ids.length &&
    ids.every((id) => typeof id === "string")
}

function failure(error: unknown) {
  if (error instanceof MissingChannel) return Response.json({ error: "channel_not_found" }, { status: 404 })
  if (error instanceof InvalidLineup) return Response.json({ error: error.message }, { status: 400 })
  throw error
}

export const GET = hostedRoute(async (request) => {
  const blocked = rejectCrossSite(request)
  if (blocked) return blocked
  const channelId = new URL(request.url).searchParams.get("channel")
  try {
    return Response.json(await ensureLineup(channelId))
  } catch (error) {
    return failure(error)
  }
})

export const PUT = hostedRoute(async (request) => {
  const blocked = rejectCrossSite(request)
  if (blocked) return blocked
  const read = await readJsonBody(request, 512 * 1024)
  if (!read.ok) return read.response
  const body = read.body
  if (!body || typeof body !== "object" ||
    !("channelId" in body) || !(body.channelId === null || isChannelId(body.channelId)) ||
    !("revision" in body) || typeof body.revision !== "number" || !Number.isSafeInteger(body.revision) || body.revision < 0 ||
    !("entries" in body) || !Array.isArray(body.entries) || body.entries.length > MAX_CHANNEL_SHOWS ||
    !body.entries.every(validBatch)
  ) {
    return Response.json({ error: "invalid_lineup" }, { status: 400 })
  }
  try {
    const result = await saveLineup(body.channelId, { revision: body.revision, entries: body.entries })
    return Response.json(result, { status: "error" in result ? 409 : 200 })
  } catch (error) {
    return failure(error)
  }
})
