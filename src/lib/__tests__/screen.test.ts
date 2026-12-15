import { beforeEach, describe, expect, it, vi } from "vitest"

let playback: { paused: boolean } | null
let kernelOn: boolean | null
let available: boolean
const powerCalls: boolean[] = []
const pauseCalls: boolean[] = []

vi.mock("@/lib/mpv-ipc", () => ({
  getPlaybackState: async () => playback,
  setPaused: async (paused: boolean) => {
    pauseCalls.push(paused)
    if (playback) playback.paused = paused
  },
}))
vi.mock("@/lib/platform", () => ({
  canControlScreen: () => available,
  monitorsOn: () => kernelOn,
  setMonitorsPower: async (on: boolean) => {
    powerCalls.push(on)
    kernelOn = kernelOn === null ? null : on
  },
}))

const { getScreen, resumeIfScreenWoke, screenOff, screenOn } = await import("@/lib/screen")

beforeEach(async () => {
  playback = null
  kernelOn = true
  available = true
  powerCalls.length = 0
  pauseCalls.length = 0
  delete process.env.NIGHTSCREEN_MOCK
  // Clear what an earlier test left behind.
  kernelOn = true
  await getScreen()
})

describe("screen off", () => {
  it("pauses playing video and remembers it", async () => {
    playback = { paused: false }
    const status = await screenOff()
    expect(powerCalls).toEqual([false])
    expect(pauseCalls).toEqual([true])
    expect(status).toEqual({ available: true, on: false, pausedByScreenOff: true })
  })

  it("leaves already-paused video alone, and screen on leaves it paused", async () => {
    playback = { paused: true }
    expect((await screenOff()).pausedByScreenOff).toBe(false)
    await screenOn()
    expect(pauseCalls).toEqual([])
    expect(playback.paused).toBe(true)
  })

  it("just turns the screen off when nothing plays", async () => {
    const status = await screenOff()
    expect(status).toEqual({ available: true, on: false, pausedByScreenOff: false })
    expect(pauseCalls).toEqual([])
  })

  it("keeps the memory when pressed twice", async () => {
    playback = { paused: false }
    await screenOff()
    expect((await screenOff()).pausedByScreenOff).toBe(true)
    expect(pauseCalls).toEqual([true])
  })
})

describe("screen on", () => {
  it("resumes only what screen off paused", async () => {
    playback = { paused: false }
    await screenOff()
    const status = await screenOn()
    expect(powerCalls).toEqual([false, true])
    expect(pauseCalls).toEqual([true, false])
    expect(status).toEqual({ available: true, on: true, pausedByScreenOff: false })
  })

  it("doesn't resume twice", async () => {
    playback = { paused: false }
    await screenOff()
    await screenOn()
    playback!.paused = true // the viewer paused it themselves
    await screenOn()
    expect(playback!.paused).toBe(true)
  })
})

describe("woken without the remote", () => {
  it("reports the real state, and resumes what screen off paused", async () => {
    playback = { paused: false }
    await screenOff()
    expect((await getScreen()).on).toBe(false)

    kernelOn = true // input at the desk
    const status = await getScreen()
    expect(status).toEqual({ available: true, on: true, pausedByScreenOff: false })
    expect(playback.paused).toBe(false)
    expect(pauseCalls).toEqual([true, false])
  })

  it("resumes on a status poll too", async () => {
    playback = { paused: false }
    await screenOff()
    kernelOn = true
    await resumeIfScreenWoke()
    expect(playback.paused).toBe(false)
  })

  it("doesn't resume while the screen stays off", async () => {
    playback = { paused: false }
    await screenOff()
    await resumeIfScreenWoke()
    expect(playback.paused).toBe(true)
  })
})

describe("without kernel state", () => {
  it("falls back on what was asked for last", async () => {
    kernelOn = null
    playback = { paused: false }
    expect((await screenOff()).on).toBe(false)
    expect((await screenOn()).on).toBe(true)
    expect(playback.paused).toBe(false)
  })
})

describe("without niri", () => {
  it("is unavailable, and touches nothing", async () => {
    available = false
    expect(await getScreen()).toEqual({ available: false, on: true, pausedByScreenOff: false })
  })

  it("is unavailable in mock mode", async () => {
    process.env.NIGHTSCREEN_MOCK = "1"
    expect((await getScreen()).available).toBe(false)
  })
})
