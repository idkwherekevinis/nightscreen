"use client"

import type { ReactNode } from "react"
import { MonitorPlay } from "lucide-react"

/** Set when /watch was reached from this app, so Cancel can go back there. */
export const FROM_KEY = "nightscreen.watch.from"

/**
 * A full page load, not a client transition: that is what registers the
 * offline shell for /watch.
 */
export function WatchLink({ className, children = "Watch here" }: { className: string; children?: ReactNode }) {
  return (
    <a
      href="/watch"
      className={className}
      onClick={() => {
        try {
          sessionStorage.setItem(FROM_KEY, "1")
        } catch {
          // Storage off: Cancel stays on the page.
        }
      }}
    >
      <MonitorPlay aria-hidden />
      {children}
    </a>
  )
}
