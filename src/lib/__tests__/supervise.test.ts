import { describe, expect, it } from "vitest"

const { createSupervisor } = await import("../../../desktop/supervise.cjs")

const LIMIT = 3
const WINDOW_MS = 2 * 60_000

function setup(opts: { relaunch?: () => Promise<boolean>; quitting?: () => boolean } = {}) {
  let clock = 0
  const sleeps: number[] = []
  const gaveUp: number[] = []
  let launches = 0
  const supervisor = createSupervisor({
    relaunch:
      opts.relaunch ??
      (async () => {
        launches += 1
        return true
      }),
    giveUp: (code: number) => gaveUp.push(code),
    quitting: opts.quitting ?? (() => false),
    sleep: async (ms: number) => {
      sleeps.push(ms)
      clock += ms
    },
    now: () => clock,
    limit: LIMIT,
    windowMs: WINDOW_MS,
  })
  return {
    supervisor,
    sleeps,
    gaveUp,
    launches: () => launches,
    advance: (ms: number) => {
      clock += ms
    },
  }
}

describe("desktop server supervisor", () => {
  it("restarts a crashed server after 1, 2, then 4 seconds, and gives up on the fourth crash", async () => {
    const s = setup()
    await s.supervisor.recover(1)
    await s.supervisor.recover(1)
    await s.supervisor.recover(1)
    expect(s.sleeps).toEqual([1000, 2000, 4000])
    expect(s.launches()).toBe(3)
    await s.supervisor.recover(7)
    expect(s.gaveUp).toEqual([7])
    expect(s.launches()).toBe(3)
  })

  it("forgets crashes after the window passes", async () => {
    const s = setup()
    for (let i = 0; i < LIMIT; i++) await s.supervisor.recover(1)
    s.advance(WINDOW_MS)
    await s.supervisor.recover(1)
    expect(s.gaveUp).toEqual([])
    expect(s.launches()).toBe(LIMIT + 1)
  })

  it("does not count Wi-Fi rebinds as crashes", async () => {
    const s = setup()
    for (let i = 0; i < 10; i++) await s.supervisor.rebind()
    expect(s.launches()).toBe(10)
    expect(s.gaveUp).toEqual([])
    expect(s.sleeps).toEqual([])
  })

  it("keeps the full crash budget after rebinds", async () => {
    const s = setup()
    for (let i = 0; i < 5; i++) await s.supervisor.rebind()
    for (let i = 0; i < LIMIT; i++) await s.supervisor.recover(1)
    expect(s.gaveUp).toEqual([])
    await s.supervisor.recover(1)
    expect(s.gaveUp).toEqual([1])
  })

  it("treats a server that won't start after a rebind as a crash", async () => {
    let attempts = 0
    const s = setup({
      relaunch: async () => {
        attempts += 1
        return attempts > 2
      },
    })
    await s.supervisor.rebind()
    expect(attempts).toBe(3)
    expect(s.sleeps).toEqual([1000, 2000])
    expect(s.gaveUp).toEqual([])
  })

  it("starts nothing while the app is quitting", async () => {
    const s = setup({ quitting: () => true })
    await s.supervisor.rebind()
    await s.supervisor.recover(1)
    expect(s.launches()).toBe(0)
  })
})
