"use client"

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { SingleTabNotice } from "@/components/single-tab-notice"
import { openSingleTab, type SingleTabRole, type SingleTabSession } from "@/lib/single-tab"

export function useSingleTab(enabled = true) {
  const [sessionRole, setSessionRole] = useState<SingleTabRole>("checking")
  const [wasEnabled, setWasEnabled] = useState(enabled)
  const session = useRef<SingleTabSession | null>(null)
  if (enabled !== wasEnabled) {
    setWasEnabled(enabled)
    setSessionRole("checking")
  }
  const role = enabled ? sessionRole : "solo"

  useEffect(() => {
    if (!enabled) {
      session.current?.stop()
      session.current = null
      return
    }
    const next = openSingleTab({ onRole: setSessionRole })
    session.current = next
    next.start()
    return () => {
      next.stop()
      if (session.current === next) session.current = null
    }
  }, [enabled])

  const takeOver = useCallback(() => {
    session.current?.takeOver()
  }, [])

  return {
    role,
    takeOver,
    active: role === "owner" || role === "solo",
  }
}

/** Renders children only while this tab owns the origin. */
export function SingleTabGate({
  enabled = true,
  children,
}: {
  enabled?: boolean
  children: ReactNode
}) {
  const { role, takeOver, active } = useSingleTab(enabled)
  if (active) return children
  if (role === "checking") return <SingleTabNotice kind="checking" />
  return <SingleTabNotice kind={role === "moved" ? "moved" : "blocked"} onUse={takeOver} />
}
