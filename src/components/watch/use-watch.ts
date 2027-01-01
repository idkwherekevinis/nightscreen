"use client"

import { useEffect, useState, useSyncExternalStore } from "react"
import { usePlaybackEvents } from "@/hooks/use-playback-status"
import { usePoll } from "@/hooks/use-poll"
import { activeChannelKey } from "@/lib/channels"
import { watchApi } from "@/lib/watch/api"
import { createWatchController } from "@/lib/watch/controller"

const STATUS_MS = 4000
const HEARTBEAT_MS = 5000
const COMMAND_MS = 1000
const PEEK_MS = 2000
const LINEUP_MS = 15_000
const PREPARE_LIMIT_MS = 60_000
const LAUNCH_LIMIT_MS = 120_000

export function useWatch() {
  const [controller] = useState(createWatchController)
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getInitialSnapshot)
  const { model, store } = snapshot
  const session = model.session
  const starting = session.kind === "starting"
  const blocked = session.kind === "starting" && session.blocked
  const launchId = session.kind === "none" ? null : session.launchId

  usePlaybackEvents(controller.applyStatus)
  usePoll(controller.refresh, STATUS_MS)
  // Waiting for Peak to start an episode: ask more often than usual.
  usePoll(controller.refresh, 1000, { enabled: starting && !launchId, immediate: false })
  usePoll(controller.pollCommands, COMMAND_MS, { enabled: session.kind === "watching" })
  usePoll(
    async () => controller.setPeek((await watchApi.player()).playback),
    PEEK_MS,
    { enabled: session.kind === "none" && !!store?.runtime.running },
  )

  const channelId = store ? activeChannelKey(store) : null
  const lineupKey = store ? `${channelId} ${store.runtime.nowPlaying?.launchId}` : null
  const loadLineup = async () => {
    if (store) controller.setLineup(await watchApi.lineup(channelId))
  }
  usePoll(loadLineup, LINEUP_MS, { immediate: false })
  useEffect(() => {
    void loadLineup().catch(() => undefined)
    // Only a new channel or episode is a reason to fetch early.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lineupKey])

  // Not usePoll: heartbeats must go on while the page is hidden.
  useEffect(() => {
    const timer = setInterval(() => void controller.beat(), HEARTBEAT_MS)
    return () => clearInterval(timer)
  }, [controller])

  useEffect(() => {
    if (!starting || blocked) return
    const timer = setTimeout(
      () => controller.timedOut(launchId ? "prepare_timeout" : "no_launch"),
      launchId ? PREPARE_LIMIT_MS : LAUNCH_LIMIT_MS,
    )
    return () => clearTimeout(timer)
  }, [controller, starting, blocked, launchId])

  useEffect(() => {
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) void controller.refresh()
    }
    window.addEventListener("pagehide", controller.pageHidden)
    window.addEventListener("pageshow", restored)
    return () => {
      window.removeEventListener("pagehide", controller.pageHidden)
      window.removeEventListener("pageshow", restored)
    }
  }, [controller])

  return { ...snapshot, controller }
}

export type Watching = ReturnType<typeof useWatch>
