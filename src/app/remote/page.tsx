import type { Metadata } from "next"
import { appMetadata, appViewport } from "@/app/web-app"
import { Remote } from "@/components/remote"
import { clientStore } from "@/lib/client-store"
import { readStore } from "@/lib/store"

export const dynamic = "force-dynamic"

export const metadata: Metadata = { ...appMetadata, title: "Nightscreen remote" }

export const viewport = appViewport

export default async function RemotePage() {
  // No play history (server-only, large) and no raw addon URLs (debrid keys).
  const initial = clientStore(await readStore())
  return <Remote initial={initial} />
}
