"use client"

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react"
import type { PlaybackStatus } from "@/lib/local-api-contract"
import { ownDevice } from "@/lib/watch/state"

/** Server-sent status, so a handover shows within a second. Polling covers a dropped stream. */
export function usePlaybackEvents(onStatus: (status: PlaybackStatus) => void, enabled = true) {
  const handler = useRef(onStatus)
  useEffect(() => {
    handler.current = onStatus
  })
  useEffect(() => {
    if (!enabled || typeof EventSource === "undefined") return
    const source = new EventSource("/api/playback/events")
    source.addEventListener("playback", (event) => {
      try {
        handler.current(JSON.parse((event as MessageEvent<string>).data) as PlaybackStatus)
      } catch {
        // A cut-off event; the next one or the poll has it.
      }
    })
    return () => source.close()
  }, [enabled])
}

/** Who holds playback: the latest of the event stream and the polled status. */
export function usePlaybackStatus(polled: PlaybackStatus | undefined, enabled: boolean) {
  const [status, setStatus] = useState<PlaybackStatus | null>(null)
  const [seen, setSeen] = useState<PlaybackStatus | undefined>(undefined)
  if (polled !== seen) {
    setSeen(polled)
    if (polled) setStatus(polled)
  }
  usePlaybackEvents(setStatus, enabled)
  const set = useCallback((next: PlaybackStatus) => setStatus(next), [])
  return [enabled ? status : null, set] as const
}

const subscribeNever = () => () => {}

/** The label this browser takes playback with. Null while server rendering. */
export function useOwnDevice(): string | null {
  return useSyncExternalStore(
    subscribeNever,
    () => ownDevice(navigator.userAgent, navigator.maxTouchPoints),
    () => null,
  )
}
