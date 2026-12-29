import { searchTitles } from "@/lib/cinemeta"
import { hostedRoute } from "@/lib/hosted-api"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export const GET = hostedRoute(async (request) => {
  const { searchParams } = new URL(request.url)
  const q = searchParams.get("q")?.trim() ?? ""
  if (q.length < 2) {
    return Response.json({ results: [] })
  }

  try {
    const results = await searchTitles(q)
    return Response.json({ results })
  } catch (err) {
    const message = err instanceof Error ? err.message : "Search failed"
    return Response.json({ error: message }, { status: 502 })
  }
})
