import { Dashboard } from "@/components/dashboard"
import { PairingOverlay } from "@/components/pairing-overlay"
import { clientStore } from "@/lib/client-store"
import { remoteUrls } from "@/lib/lan"
import { readStore } from "@/lib/store"

export const dynamic = "force-dynamic"

export default async function Local() {
  // No play history (server-only, large) and no raw addon URLs (debrid keys).
  const initial = clientStore(await readStore())
  return (
    <>
      <Dashboard initial={initial} remoteUrls={remoteUrls()} />
      <PairingOverlay />
    </>
  )
}
