import {
  browserPlaybackState,
  enqueueBrowserCommand,
  playbackTarget,
} from "@/lib/browser-playback"
import { getPlaybackState, setPaused } from "@/lib/mpv-ipc"
import { canControlScreen, monitorsOn, setMonitorsPower } from "@/lib/platform"

async function currentPlayback() {
  if (playbackTarget() === "browser") return browserPlaybackState()
  return getPlaybackState()
}

async function pausePlayback(paused: boolean) {
  if (playbackTarget() === "browser") {
    enqueueBrowserCommand(paused ? "pause" : "play")
    return
  }
  await setPaused(paused)
}

/**
 * Turn the monitors off from the phone remote and back on, and pause what
 * plays meanwhile.
 *
 * The monitors' real state comes from the kernel (monitorsOn), because niri
 * wakes them on input at the desk without telling us. Whatever Screen off
 * paused is resumed the next time we see the monitors on, however they woke:
 * Screen on, or input at the desk, noticed on the next status poll. Only what
 * Screen off paused resumes. Playback paused already stays paused.
 */

type State = {
  /** Screen off paused playback, and nothing has resumed it yet. */
  pausedByScreenOff: boolean
  /** The last thing we asked for. Used only where the kernel shows nothing. */
  commandedOff: boolean
}

const globalForScreen = globalThis as typeof globalThis & { __nightscreenScreen?: State }
const state: State = (globalForScreen.__nightscreenScreen ??= { pausedByScreenOff: false, commandedOff: false })

export type ScreenStatus = {
  /** False off niri (other systems, mock mode): hide the control. */
  available: boolean
  on: boolean
  pausedByScreenOff: boolean
}

/** How long to wait for the kernel to show the new state, so a poll right after doesn't read the old one. */
const SETTLE_MS = 1500

async function settle(on: boolean) {
  const until = Date.now() + SETTLE_MS
  while (monitorsOn() !== null && monitorsOn() !== on && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 100))
  }
}

async function resumeWhatWePaused() {
  if (!state.pausedByScreenOff) return
  state.pausedByScreenOff = false
  const playback = await currentPlayback()
  if (playback?.paused) await pausePlayback(false).catch(() => undefined)
}

export async function getScreen(): Promise<ScreenStatus> {
  if (process.env.NIGHTSCREEN_MOCK === "1" || !canControlScreen()) {
    return { available: false, on: true, pausedByScreenOff: false }
  }
  const on = monitorsOn() ?? !state.commandedOff
  state.commandedOff = !on
  if (on) await resumeWhatWePaused()
  return { available: true, on, pausedByScreenOff: state.pausedByScreenOff }
}

/** Cheap while Screen off hasn't paused anything: lets other polls resume playback after a wake at the desk. */
export async function resumeIfScreenWoke(): Promise<void> {
  if (state.pausedByScreenOff) await getScreen()
}

export async function screenOff(): Promise<ScreenStatus> {
  await setMonitorsPower(false)
  state.commandedOff = true
  const playback = await currentPlayback()
  if (playback && !playback.paused) {
    await pausePlayback(true)
    state.pausedByScreenOff = true
  }
  await settle(false)
  return getScreen()
}

export async function screenOn(): Promise<ScreenStatus> {
  await setMonitorsPower(true)
  state.commandedOff = false
  await resumeWhatWePaused()
  await settle(true)
  return getScreen()
}
