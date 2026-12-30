"use client"

import { createContext, useContext, type ReactNode } from "react"
import type { ActionResponse } from "@/lib/setup-contract"

/** What the hosted site adds around the dashboard. Null on the local pages. */
export type Session = {
  /** Nightscreen can't be reached: controls that change something wait. */
  paused: boolean
  /** Goes up when data should be fetched again, such as after a reconnect. */
  epoch: number
  /** The site's own address, shown in the dashboard's top row. */
  address: string
  /** The connection message, or null when there is nothing to say. */
  banner: ReactNode
  /** Pull, rebuild and wait until this copy is running again. */
  updateNightscreen?: () => Promise<ActionResponse>
}

export const SessionContext = createContext<Session | null>(null)

export const useSession = () => useContext(SessionContext)
export const usePaused = () => useContext(SessionContext)?.paused ?? false
