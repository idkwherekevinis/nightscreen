import type { Metadata, Viewport } from "next"
import { Remote } from "@/components/remote"
import { clientStore } from "@/lib/client-store"
import { readStore } from "@/lib/store"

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
  // No play history (server-only, large) and no raw addon URLs (debrid keys).
  const initial = clientStore(await readStore())
  return <Remote initial={initial} />
}
