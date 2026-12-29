"use client"

import { createContext, useContext, type ReactNode } from "react"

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
}

export const SessionContext = createContext<Session | null>(null)

export const useSession = () => useContext(SessionContext)
export const usePaused = () => useContext(SessionContext)?.paused ?? false
