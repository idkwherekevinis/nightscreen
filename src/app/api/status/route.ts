import { getStatus } from "@/lib/orchestrator"
import { forClient } from "@/lib/shuffle"
import { publicSource } from "@/lib/sources"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET() {
  const store = forClient(await getStatus())
  // Saved addon URLs can hold debrid keys; status only needs to show them.
  const sources = store.sources?.map(publicSource)
  return Response.json(sources ? { ...store, sources } : store)
}
