import { discover, type DiscoverSort, type DiscoverType } from "@/lib/discover"
import { hostedRoute } from "@/lib/hosted-api"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const TYPES: readonly DiscoverType[] = ["all", "anime", "series", "movie"]
const SORTS: readonly DiscoverSort[] = ["popular", "year"]

export const GET = hostedRoute(async (request) => {
  const params = new URL(request.url).searchParams
  const type = TYPES.find((t) => t === params.get("type")) ?? "all"
  const sort = SORTS.find((s) => s === params.get("sort")) ?? "popular"
  const genre = params.get("genre")?.trim().slice(0, 40) || undefined
  const limit = Math.min(60, Math.max(10, Number(params.get("limit")) || 40))
  try {
    return Response.json({ results: await discover({ type, genre, sort, limit }) })
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to load discovery"
    return Response.json({ error: message }, { status: 502 })
  }
})
