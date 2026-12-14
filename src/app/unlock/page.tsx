import type { Metadata } from "next"
import { UnlockForm } from "@/components/unlock-form"

export const metadata: Metadata = { title: "Nightscreen · PIN" }

export default async function UnlockPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>
}) {
  const { next } = await searchParams
  // Only ever send people back to a page on this app.
  const target = next && next.startsWith("/") && !next.startsWith("//") ? next : "/"
  return <UnlockForm next={target} />
}
