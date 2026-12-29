/**
 * Whether Nightscreen still answers. A blip is ignored, a real disconnect is
 * waited out, and the first good answer ends it.
 */
export type Phase = "connected" | "suspect" | "disconnected" | "unpaired"
export type Answer = "alive" | "unpaired" | "down"
export type State =
  | { phase: "connected" }
  | { phase: "suspect"; since: number; fails: number }
  | { phase: "disconnected"; retries: number }
  | { phase: "unpaired" }

const CONNECTED_MS = 5000
const SUSPECT_MS = 2000
const RETRY_MS = [2000, 5000]
const SLOW_MS = 10_000
const GRACE_MS = 10_000
/** Time alone isn't enough: a laptop can sleep between two checks. */
const MIN_FAILS = 3

export function next(state: State, answer: Answer, now: number): State {
  if (answer === "alive") return { phase: "connected" }
  if (answer === "unpaired") return { phase: "unpaired" }
  switch (state.phase) {
    case "connected":
      return { phase: "suspect", since: now, fails: 1 }
    case "suspect": {
      const fails = state.fails + 1
      if (now - state.since >= GRACE_MS && fails >= MIN_FAILS) return { phase: "disconnected", retries: 0 }
      return { phase: "suspect", since: state.since, fails }
    }
    case "disconnected":
      return { phase: "disconnected", retries: state.retries + 1 }
    case "unpaired":
      return state
  }
}

export function delay(state: State): number | null {
  switch (state.phase) {
    case "connected":
      return CONNECTED_MS
    case "suspect":
      return SUSPECT_MS
    case "disconnected":
      return RETRY_MS[state.retries] ?? SLOW_MS
    case "unpaired":
      return null
  }
}

export function createLiveness({ probe, onAnswer }: { probe: () => Promise<Answer>; onAnswer: (phase: Phase) => void }) {
  let state: State = { phase: "connected" }
  let timer: ReturnType<typeof setTimeout> | undefined
  /** Set while running. A new one each start, so late answers can tell. */
  let run: { probing: boolean } | null = null

  function schedule() {
    clearTimeout(timer)
    const ms = delay(state)
    if (ms !== null) timer = setTimeout(() => void check(), ms)
  }

  function apply(answer: Answer) {
    state = next(state, answer, Date.now())
    schedule()
    onAnswer(state.phase)
  }

  async function check() {
    const current = run
    if (!current || current.probing) return
    clearTimeout(timer)
    current.probing = true
    const answer = await probe().catch((): Answer => "down")
    current.probing = false
    if (run === current) apply(answer)
  }

  return {
    start(phase: "connected" | "disconnected" = "connected") {
      if (run) return
      run = { probing: false }
      state = phase === "connected" ? { phase } : { phase, retries: 0 }
      schedule()
    },
    stop() {
      run = null
      clearTimeout(timer)
    },
    check,
    requestFailed() {
      if (run && state.phase === "connected") apply("down")
    },
    phase: () => state.phase,
  }
}
