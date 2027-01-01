import type { Metadata } from "next"
import { appMetadata, appViewport } from "@/app/web-app"
import { Watch } from "@/components/watch/watch"
import "./watch.css"

export const metadata: Metadata = { ...appMetadata, title: "Nightscreen · Watch here" }

export const viewport = appViewport

// Static on purpose: the offline shell caches this HTML, so it holds no data.
export default function WatchPage() {
  return <Watch />
}
