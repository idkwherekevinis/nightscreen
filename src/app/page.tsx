import { Dashboard } from "@/components/dashboard"
import { lanAddresses } from "@/lib/lan"
import { getStatus } from "@/lib/orchestrator"
import { forClient } from "@/lib/shuffle"

export const dynamic = "force-dynamic"

export default async function Home() {
  // The play history is server-only and would bloat the page.
  const initial = forClient(await getStatus())
  const port = process.env.PORT || "3847"
  const remoteUrls = lanAddresses().map((ip) => `http://${ip}:${port}/remote`)
  return <Dashboard initial={initial} remoteUrls={remoteUrls} />
}
