import { activeChannelKey } from "@/lib/channels"
import { ensureLineup } from "@/lib/lineup"
import { logEvent } from "@/lib/log"
import { readStore } from "@/lib/store"
import { getUpcoming } from "@/lib/upcoming"

const server = globalThis as typeof globalThis & { lineupTimersStarted?: boolean }

async function topUp() {
  const store = await readStore()
  if (store.runtime.running && store.runtime.nowPlaying) await ensureLineup(activeChannelKey(store))
}

export function startLineupTimers() {
  if (server.lineupTimersStarted) return
  server.lineupTimersStarted = true
  const tick = () => void topUp().catch(() => logEvent("lineup", "Retrying top-up next minute"))
  const refresh = () => void getUpcoming().catch(() => logEvent("upcoming", "Daily refresh failed"))
  tick()
  refresh()
  setInterval(tick, 60_000).unref()
  setInterval(refresh, 24 * 60 * 60_000).unref()
}
