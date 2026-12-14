import type { Metadata } from "next"
import { UnlockForm } from "@/components/unlock-form"
import { safeNextPath } from "@/lib/locked"

export const metadata: Metadata = { title: "Nightscreen · PIN" }

export default async function UnlockPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>
}) {
  const { next } = await searchParams
  // Only ever send people back to a page on this app.
  return <UnlockForm next={safeNextPath(next)} />
}
