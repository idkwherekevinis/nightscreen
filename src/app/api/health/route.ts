import { runHealthCheck } from "@/lib/health"
import { hostedRoute } from "@/lib/hosted-api"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export const GET = hostedRoute(async () => {
  return Response.json(await runHealthCheck())
})
