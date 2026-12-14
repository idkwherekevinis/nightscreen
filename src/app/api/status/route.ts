import { clientStore } from "@/lib/client-store"
import { getStatus } from "@/lib/orchestrator"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET() {
  // Without the play history, and with addon URLs redacted (they can hold debrid keys).
  return Response.json(clientStore(await getStatus()))
}
