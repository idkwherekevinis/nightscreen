import { hostedRoute } from "@/lib/hosted-api"
import { getUpcoming } from "@/lib/upcoming"

export const GET = hostedRoute(async () => {
  try {
    return Response.json(await getUpcoming())
  } catch {
    return Response.json({ error: "upcoming_unavailable" }, { status: 502 })
  }
})
