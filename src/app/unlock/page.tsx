import type { Metadata } from "next"
import { appMetadata, appViewport } from "@/app/web-app"
import { UnlockForm } from "@/components/unlock-form"
import { safeNextPath } from "@/lib/locked"

export const metadata: Metadata = { ...appMetadata, title: "Nightscreen · PIN" }

export const viewport = appViewport

export default async function UnlockPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>
}) {
  const { next } = await searchParams
  // Only ever send people back to a page on this app.
  return <UnlockForm next={safeNextPath(next)} />
}
