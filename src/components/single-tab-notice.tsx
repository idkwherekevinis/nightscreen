"use client"

import { Logo } from "@/components/logo"
import { Button } from "@/components/ui/button"

export function SingleTabNotice({
  kind,
  onUse,
}: {
  kind: "checking" | "blocked" | "moved"
  onUse?: () => void
}) {
  return (
    <main className="flex min-h-dvh flex-1 flex-col items-center justify-center px-5 text-center">
      <div className="flex items-center gap-3">
        <Logo />
        <span className="ns-wordmark text-[1.6rem]">
          Night<i>screen</i>
        </span>
      </div>
      {kind === "checking" ? null : (
        <>
          <p className="mt-8 text-[var(--ns-ink)]">
            {kind === "moved" ? "moved to another tab" : "nightscreen is open in another tab."}
          </p>
          <p className="mt-2 text-sm text-[var(--ns-muted)]">only one tab can run it at a time.</p>
          <Button
            className="mt-6"
            size="lg"
            variant={kind === "moved" ? "secondary" : "default"}
            onClick={onUse}
          >
            use this tab
          </Button>
        </>
      )}
    </main>
  )
}
