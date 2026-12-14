import type { Metadata, Viewport } from "next"
import { Remote } from "@/components/remote"
import { getStatus } from "@/lib/orchestrator"

export const dynamic = "force-dynamic"

export const metadata: Metadata = {
  title: "Nightscreen remote",
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#09080b",
}

export default async function RemotePage() {
  const initial = await getStatus()
  return <Remote initial={initial} />
}
