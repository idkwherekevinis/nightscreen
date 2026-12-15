"use client"

import { toggleTheme } from "@/lib/theme"

/**
 * Light/dark switch. The page already has its theme before React runs, so
 * both labels are in the markup and CSS shows the one that applies.
 */
export function ThemeToggle({ className = "" }: { className?: string }) {
  return (
    <button
      type="button"
      className={`ns-theme-toggle ${className}`}
      aria-label="Toggle light and dark theme"
      onClick={() => toggleTheme(document.documentElement, localStorage)}
    >
      <i aria-hidden />
      <span className="ns-theme-light">Light</span>
      <span className="ns-theme-dark">Dark</span>
    </button>
  )
}
