import { hostedRoute, readObjectBody } from "@/lib/hosted-api"
import { rejectCrossSite } from "@/lib/request-guard"
import { updateStore } from "@/lib/store"

type Context = { params: Promise<{ showId: string }> }

export const PUT = hostedRoute<Context>(async (request, context) => {
  const blocked = rejectCrossSite(request)
  if (blocked) return blocked
  const body = await readObjectBody(request)
  if (body instanceof Response) return body
  const { catalogId } = body
  if (catalogId !== null && (typeof catalogId !== "string" || !/^(anilist|tmdb):[1-9]\d{0,9}$/.test(catalogId))) {
    return Response.json({ error: "invalid_catalog_id" }, { status: 400 })
  }
  const { showId } = await context.params
  const store = await updateStore(s => {
    if (!s.shows.some(show => show.id === showId)) return
    if (catalogId === null) delete s.upcomingMatches?.[showId]
    else s.upcomingMatches = { ...s.upcomingMatches, [showId]: catalogId }
  })
  if (!store.shows.some(show => show.id === showId)) {
    return Response.json({ error: "show_not_found" }, { status: 404 })
  }
  return Response.json({ showId, catalogId })
})
