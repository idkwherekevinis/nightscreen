import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createLiveness, type Answer, type Phase } from "../liveness"

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)

function started(phase?: "connected" | "disconnected") {
  const server = { answer: "alive" as Answer }
  const asked: number[] = []
  const phases: Phase[] = []
  const began = Date.now()
  const liveness = createLiveness({
    probe: async () => {
      asked.push(Date.now() - began)
      return server.answer
    },
    onAnswer: (now) => phases.push(now),
  })
  liveness.start(phase)
  return { server, asked, phases, liveness }
}

function held() {
  const waiting: ((answer: Answer) => void)[] = []
  const phases: Phase[] = []
  const liveness = createLiveness({
    probe: () => new Promise<Answer>((resolve) => waiting.push(resolve)),
    onAnswer: (now) => phases.push(now),
  })
  liveness.start()
  return { waiting, phases, liveness }
}

describe("liveness", () => {
  it("never disconnects over a blip", async () => {
    const { server, phases, liveness } = started()
    server.answer = "down"
    await wait(9000)
    server.answer = "alive"
    await wait(60_000)
    expect(phases).not.toContain("disconnected")
    expect(liveness.phase()).toBe("connected")
  })

  it("disconnects ten seconds after the first failure, not before", async () => {
    const { server, liveness } = started()
    server.answer = "down"
    await wait(5000 + 9999)
    expect(liveness.phase()).toBe("suspect")
    await wait(1)
    expect(liveness.phase()).toBe("disconnected")
  })

  it("needs more than two failures, however far apart", async () => {
    const { server, liveness } = started()
    server.answer = "down"
    liveness.requestFailed()
    vi.setSystemTime(Date.now() + 60_000)
    await liveness.check()
    expect(liveness.phase()).toBe("suspect")
  })

  it("counts one failed request, and looks again two seconds later", async () => {
    const { asked, phases, liveness } = started()
    liveness.requestFailed()
    liveness.requestFailed()
    expect(phases).toEqual(["suspect"])
    expect(asked).toEqual([])
    await wait(2000)
    expect(asked).toEqual([2000])
  })

  it("retries after 2, 5 and then every 10 seconds", async () => {
    const { server, asked } = started("disconnected")
    server.answer = "down"
    await wait(27_000)
    expect(asked).toEqual([2000, 7000, 17_000, 27_000])
  })

  it("starts the backoff over on a second outage", async () => {
    const { server, asked, liveness } = started("disconnected")
    server.answer = "down"
    await wait(27_000)
    server.answer = "alive"
    await liveness.check()
    expect(liveness.phase()).toBe("connected")
    server.answer = "down"
    await wait(15_000)
    expect(liveness.phase()).toBe("disconnected")
    asked.length = 0
    const from = Date.now()
    await wait(2000)
    expect(asked).toHaveLength(1)
    await wait(5000)
    expect(asked).toHaveLength(2)
    expect(Date.now() - from).toBe(7000)
  })

  it("checks at once when asked", async () => {
    const { asked, liveness } = started()
    await liveness.check()
    expect(asked).toEqual([0])
    await wait(5000)
    expect(asked).toEqual([0, 5000])
  })

  it("never overlaps checks", async () => {
    const { waiting, liveness } = held()
    void liveness.check()
    void liveness.check()
    liveness.requestFailed()
    await wait(60_000)
    expect(waiting).toHaveLength(1)
  })

  it("stops everything once unpaired", async () => {
    const { server, asked, liveness } = started()
    server.answer = "unpaired"
    await wait(60_000)
    expect(liveness.phase()).toBe("unpaired")
    expect(asked).toEqual([5000])
  })

  it("ignores an answer that arrives after stopping", async () => {
    const { waiting, phases, liveness } = held()
    void liveness.check()
    liveness.stop()
    liveness.start()
    waiting[0]("unpaired")
    await wait(0)
    expect(phases).toEqual([])
    expect(liveness.phase()).toBe("connected")
    await wait(5000)
    expect(waiting).toHaveLength(2)
  })

  it("does nothing while stopped", async () => {
    const { asked, phases, liveness } = started()
    liveness.stop()
    liveness.requestFailed()
    await liveness.check()
    await wait(60_000)
    expect(asked).toEqual([])
    expect(phases).toEqual([])
  })
})
