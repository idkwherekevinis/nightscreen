import { Dashboard } from "@/components/dashboard"
import { lanAddresses } from "@/lib/lan"
import { getStatus } from "@/lib/orchestrator"

export const dynamic = "force-dynamic"

export default async function Home() {
  const initial = await getStatus()
  const port = process.env.PORT || "3847"
  const remoteUrls = lanAddresses().map((ip) => `http://${ip}:${port}/remote`)
  return <Dashboard initial={initial} remoteUrls={remoteUrls} />
}
