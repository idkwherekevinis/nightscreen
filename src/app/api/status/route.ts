import { getStatus } from "@/lib/orchestrator"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET() {
  const store = await getStatus()
  return Response.json(store)
}
