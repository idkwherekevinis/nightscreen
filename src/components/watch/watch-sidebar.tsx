"use client"

import Link from "next/link"
import { ListVideo, MonitorPlay, Settings, Smartphone } from "lucide-react"
import { Channels } from "@/components/channels"
import { Logo } from "@/components/logo"
import { ThemeToggle } from "@/components/theme-toggle"
import type { HostedStatus } from "@/lib/local-api-contract"
import type { AppStore } from "@/lib/types"

/** The dashboard's sidebar, on wide screens only. */
export function WatchSidebar({
  store,
  onStore,
  onError,
}: {
  store: HostedStatus | null
  onStore: (store: AppStore) => void
  onError: (message: string | null) => void
}) {
  return (
    <aside className="ns-side w-side">
      <Link href="/local" className="ns-side-brand w-side-brand" aria-label="Back to dashboard">
        <Logo />
        <span className="ns-wordmark text-[1.6rem]">
          Night<i>screen</i>
        </span>
      </Link>
      {store && (store.channels?.length || store.shows.length > 0) ? (
        <Channels store={store as unknown as AppStore} onStore={onStore} onError={onError} />
      ) : null}
      <Link href="/local?view=lineup" className="ns-side-link">
        <ListVideo aria-hidden />
        Lineup
      </Link>
      <span className="ns-side-link w-watch-nav" aria-current="page">
        <MonitorPlay aria-hidden />
        Watch here
      </span>
      <div className="flex flex-col gap-1 border-t border-[var(--ns-line)] pt-5 mt-auto">
        <Link href="/local?panel=remote" className="ns-side-link">
          <Smartphone aria-hidden />
          Phone remote
        </Link>
        <Link href="/local?panel=settings" className="ns-side-link">
          <Settings aria-hidden />
          Settings
        </Link>
        <ThemeToggle className="mt-4" />
      </div>
    </aside>
  )
}
