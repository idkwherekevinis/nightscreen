import { apiErrorMessage, apiFetch } from "./api"

export type DisplayInfo = {
  id: string
  label: string
  primary: boolean
}

export type DisplaysState = {
  displays: DisplayInfo[]
  openOn: string | null
}

export type OpenOnChoice = {
  /** Empty string is automatic (`openOn: null`). */
  value: string
  label: string
}

/** Next inlines this at compile time. Unset, the mock module is not loaded. */
const DISPLAYS_MOCK = process.env.NEXT_PUBLIC_NIGHTSCREEN_DISPLAYS_MOCK ?? ""

export function displayOptionLabel(display: DisplayInfo): string {
  return display.primary ? `${display.label} · main` : display.label
}

export function isOpenOnDisconnected(displays: DisplayInfo[], openOn: string | null): boolean {
  return openOn != null && openOn !== "" && !displays.some((display) => display.id === openOn)
}

/** automatic first, then each display; a saved-but-missing id stays in the list. */
export function openOnChoices(displays: DisplayInfo[], openOn: string | null): OpenOnChoice[] {
  const choices: OpenOnChoice[] = [
    { value: "", label: "automatic" },
    ...displays.map((display) => ({ value: display.id, label: displayOptionLabel(display) })),
  ]
  if (isOpenOnDisconnected(displays, openOn) && openOn) {
    choices.push({ value: openOn, label: openOn })
  }
  return choices
}

export function readDisplaysState(data: unknown): DisplaysState {
  if (!data || typeof data !== "object") throw new Error("Couldn't read the display list.")
  const row = data as { displays?: unknown; openOn?: unknown }
  if (!Array.isArray(row.displays)) throw new Error("Couldn't read the display list.")
  const displays: DisplayInfo[] = []
  for (const item of row.displays) {
    if (!item || typeof item !== "object") continue
    const display = item as { id?: unknown; label?: unknown; primary?: unknown }
    if (typeof display.id !== "string" || display.id === "") continue
    displays.push({
      id: display.id,
      label: typeof display.label === "string" && display.label !== "" ? display.label : display.id,
      primary: display.primary === true,
    })
  }
  if (row.openOn != null && typeof row.openOn !== "string") throw new Error("Couldn't read the display list.")
  return { displays, openOn: row.openOn == null || row.openOn === "" ? null : row.openOn }
}

async function mockOrNull(): Promise<DisplaysState | null> {
  if (!DISPLAYS_MOCK) return null
  const { mockDisplaysState } = await import("./displays-mock")
  return mockDisplaysState(DISPLAYS_MOCK)
}

async function mockSave(openOn: string | null): Promise<DisplaysState | null> {
  if (!DISPLAYS_MOCK) return null
  const { mockSaveOpenOn } = await import("./displays-mock")
  return mockSaveOpenOn(DISPLAYS_MOCK, openOn)
}

export async function fetchDisplays(): Promise<DisplaysState> {
  const mocked = await mockOrNull()
  if (mocked) return mocked
  const res = await apiFetch("/api/displays", { cache: "no-store" })
  const data = await res.json().catch(() => null)
  if (!res.ok) throw new Error(apiErrorMessage(data, `Couldn't load displays (${res.status}).`))
  return readDisplaysState(data)
}

export async function saveOpenOn(openOn: string | null): Promise<DisplaysState> {
  const mocked = await mockSave(openOn)
  if (mocked) return mocked
  const res = await apiFetch("/api/displays", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ openOn }),
  })
  const data = await res.json().catch(() => null)
  if (!res.ok) throw new Error(apiErrorMessage(data, `Couldn't save that setting (${res.status})`))
  return readDisplaysState(data)
}
