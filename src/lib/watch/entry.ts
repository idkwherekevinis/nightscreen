/** What the dashboard and the phone remote do about browser playback. */
import type { PlaybackStatus } from "@/lib/local-api-contract"
import { watchApi } from "@/lib/watch/api"

const STARTS = new Set(["start", "skip-show", "replay"])

/**
 * After the watching browser closes, playback still points at it with nobody
 * there, so a Start would play nowhere. Give it back to Peak first.
 */
export async function handBackIfAbandoned(
  playback: PlaybackStatus | null,
  running: boolean,
  action: string,
): Promise<void> {
  if (running || playback?.target !== "browser" || !STARTS.has(action)) return
  await watchApi.setTarget("mpv")
}

export const takeItBack = () => watchApi.setTarget("mpv")
