import type { Display, DisplaysResponse } from "./displays-client"

const TWO: Display[] = [
  { id: "HDMI-1", label: "HDMI-1", primary: true },
  { id: "DP-1", label: "DP-1", primary: false },
]

const ONE: Display[] = [{ id: "eDP-1", label: "Built-in Display", primary: true }]

const DISCONNECTED_DISPLAYS: Display[] = [{ id: "HDMI-1", label: "HDMI-1", primary: true }]

const LONG: Display[] = [
  {
    id: "HDMI-1",
    label: "DELL U2723QE UltraSharp 27-inch 4K USB-C Hub Monitor with built-in KVM and daisy-chain DisplayPort",
    primary: true,
  },
  { id: "DP-1", label: "LG UltraFine 5K Display With Extra Long Product Name", primary: false },
]

type MockKind = "two" | "one" | "disconnected" | "empty" | "long" | "error"

let memory: DisplaysResponse | null = null
let memoryKind: MockKind | null = null

function kindOf(flag: string): MockKind {
  if (flag === "one" || flag === "disconnected" || flag === "empty" || flag === "long" || flag === "error") {
    return flag
  }
  return "two"
}

function initial(kind: MockKind): DisplaysResponse {
  if (kind === "one") return { displays: ONE, openOn: null }
  if (kind === "disconnected") return { displays: DISCONNECTED_DISPLAYS, openOn: "DP-2" }
  if (kind === "empty") return { displays: [], openOn: null }
  if (kind === "long") return { displays: LONG, openOn: "HDMI-1" }
  return { displays: TWO, openOn: null }
}

function current(flag: string): DisplaysResponse {
  const kind = kindOf(flag)
  if (!memory || memoryKind !== kind) {
    memory = initial(kind)
    memoryKind = kind
  }
  return { displays: memory.displays.map((display) => ({ ...display })), openOn: memory.openOn }
}

/** Fixture used when NEXT_PUBLIC_NIGHTSCREEN_DISPLAYS_MOCK is set. */
export function mockDisplaysState(flag: string): DisplaysResponse {
  return current(flag)
}

export function mockSaveOpenOn(flag: string, openOn: string | null): DisplaysResponse {
  if (kindOf(flag) === "error") throw new Error("openOn must be a display id or null")
  const state = current(flag)
  memory = { displays: state.displays, openOn }
  return current(flag)
}

/** Tests reset the in-memory mock between cases. */
export function resetDisplaysMock() {
  memory = null
  memoryKind = null
}
