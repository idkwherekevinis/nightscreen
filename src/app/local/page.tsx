import type { Metadata } from "next"
import { appMetadata, appViewport } from "@/app/web-app"
import { Dashboard } from "@/components/dashboard"
import { clientStore } from "@/lib/client-store"
import { remoteUrls } from "@/lib/lan"
import { readStore } from "@/lib/store"

export const dynamic = "force-dynamic"

export const metadata: Metadata = appMetadata

export const viewport = appViewport

export default async function Local() {
  // No play history (server-only, large) and no raw addon URLs (debrid keys).
  const initial = clientStore(await readStore())
  return <Dashboard initial={initial} remoteUrls={remoteUrls()} />
}
