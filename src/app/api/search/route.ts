import { searchSeries } from "@/lib/cinemeta"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const q = searchParams.get("q")?.trim() ?? ""
  if (q.length < 2) {
    return Response.json({ results: [] })
  }

  try {
    const results = await searchSeries(q)
    return Response.json({ results })
  } catch (err) {
    const message = err instanceof Error ? err.message : "Search failed"
    return Response.json({ error: message }, { status: 502 })
  }
}
