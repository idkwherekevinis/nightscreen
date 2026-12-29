import { Dashboard } from "@/components/dashboard"
import { PairingOverlay } from "@/components/pairing-overlay"
import { clientStore } from "@/lib/client-store"
import { lanAddresses } from "@/lib/lan"
import { readStore } from "@/lib/store"

export const dynamic = "force-dynamic"

export default async function Home() {
  // No play history (server-only, large) and no raw addon URLs (debrid keys).
  const initial = clientStore(await readStore())
  const port = process.env.PORT || "3847"
  const remoteUrls = lanAddresses().map((ip) => `http://${ip}:${port}/remote`)
  return (
    <>
      <Dashboard initial={initial} remoteUrls={remoteUrls} />
      <PairingOverlay />
    </>
  )
}
