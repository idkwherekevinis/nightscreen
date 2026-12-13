import { getTopAnimeWorldwide } from "@/lib/anilist"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET(request: Request) {
  const url = new URL(request.url)
  const limit = Math.min(60, Math.max(10, Number(url.searchParams.get("limit")) || 40))
  try {
    const results = await getTopAnimeWorldwide(limit)
    return Response.json({ results })
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to load top anime"
    return Response.json({ error: message }, { status: 502 })
  }
}
