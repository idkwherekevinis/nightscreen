import type { DisplayInfo, DisplaysState } from "./displays"

const TWO: DisplayInfo[] = [
  { id: "HDMI-1", label: "HDMI-1", primary: true },
  { id: "DP-1", label: "DP-1", primary: false },
]

const ONE: DisplayInfo[] = [{ id: "eDP-1", label: "Built-in Display", primary: true }]

const DISCONNECTED_DISPLAYS: DisplayInfo[] = [{ id: "HDMI-1", label: "HDMI-1", primary: true }]

type MockKind = "two" | "one" | "disconnected"

let memory: DisplaysState | null = null
let memoryKind: MockKind | null = null

function kindOf(flag: string): MockKind {
  if (flag === "one" || flag === "disconnected") return flag
  return "two"
}

function initial(kind: MockKind): DisplaysState {
  if (kind === "one") return { displays: ONE, openOn: null }
  if (kind === "disconnected") return { displays: DISCONNECTED_DISPLAYS, openOn: "DP-2" }
  return { displays: TWO, openOn: null }
}

function current(flag: string): DisplaysState {
  const kind = kindOf(flag)
  if (!memory || memoryKind !== kind) {
    memory = initial(kind)
    memoryKind = kind
  }
  return { displays: memory.displays.map((display) => ({ ...display })), openOn: memory.openOn }
}

/** Fixture used when NEXT_PUBLIC_NIGHTSCREEN_DISPLAYS_MOCK is set. */
export function mockDisplaysState(flag: string): DisplaysState {
  return current(flag)
}

export function mockSaveOpenOn(flag: string, openOn: string | null): DisplaysState {
  const state = current(flag)
  memory = { displays: state.displays, openOn }
  return current(flag)
}

/** Tests reset the in-memory mock between cases. */
export function resetDisplaysMock() {
  memory = null
  memoryKind = null
}
