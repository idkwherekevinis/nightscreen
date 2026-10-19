import { Dashboard } from "@/components/dashboard"
import { getStatus } from "@/lib/orchestrator"

export const dynamic = "force-dynamic"

export default async function Home() {
  const initial = await getStatus()
  return <Dashboard initial={initial} />
}
