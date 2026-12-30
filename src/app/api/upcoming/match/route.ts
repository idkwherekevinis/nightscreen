import { hostedRoute } from "@/lib/hosted-api"
import { readStore } from "@/lib/store"
import { searchTmdb } from "@/lib/tmdb"
import { searchAniList } from "@/lib/upcoming-anilist"

export const GET = hostedRoute(async request => {
  const q = new URL(request.url).searchParams.get("q")?.trim()
  if (!q || q.length > 200) return Response.json({ error: "invalid_query" }, { status: 400 })
  const { policy } = await readStore()
  const sources = await Promise.allSettled([searchAniList(q), searchTmdb(q, policy.tmdbKey)])
  if (sources.every(source => source.status === "rejected")) {
    return Response.json({ error: "upcoming_unavailable" }, { status: 502 })
  }
  return Response.json({
    results: sources.flatMap(source => source.status === "fulfilled" ? source.value : []),
  })
})
