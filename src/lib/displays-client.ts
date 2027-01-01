import { apiErrorMessage, apiFetch } from "./api"

/**
 * Client copy of Brook's Display / DisplaysResponse (PR #69). Switch these
 * to `@/lib/types` once that PR merges. Do not add them to types.ts here.
 */
export type Display = {
  id: string
  label: string
  primary: boolean
}

export type DisplaysResponse = {
  displays: Display[]
  openOn: string | null
}

export type OpenOnChoice = {
  /** Empty string is automatic (`openOn: null`). */
  value: string
  label: string
}

/** Next inlines this at compile time. Unset, the mock module is not loaded. */
const DISPLAYS_MOCK = process.env.NEXT_PUBLIC_NIGHTSCREEN_DISPLAYS_MOCK ?? ""

export function displayOptionLabel(display: Display): string {
  return display.primary ? `${display.label} · main` : display.label
}

export function isOpenOnDisconnected(displays: Display[], openOn: string | null): boolean {
  return openOn != null && openOn !== "" && !displays.some((display) => display.id === openOn)
}

/** automatic first, then each display; a saved-but-missing id stays in the list. */
export function openOnChoices(displays: Display[], openOn: string | null): OpenOnChoice[] {
  const choices: OpenOnChoice[] = [
    { value: "", label: "automatic" },
    ...displays.map((display) => ({ value: display.id, label: displayOptionLabel(display) })),
  ]
  if (isOpenOnDisconnected(displays, openOn) && openOn) {
    choices.push({ value: openOn, label: openOn })
  }
  return choices
}

export function readDisplaysResponse(data: unknown): DisplaysResponse {
  if (!data || typeof data !== "object") throw new Error("Couldn't read the display list.")
  const row = data as { displays?: unknown; openOn?: unknown }
  if (!Array.isArray(row.displays)) throw new Error("Couldn't read the display list.")
  const displays: Display[] = []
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

async function mockOrNull(): Promise<DisplaysResponse | null> {
  if (!DISPLAYS_MOCK) return null
  const { mockDisplaysState } = await import("./displays-mock")
  return mockDisplaysState(DISPLAYS_MOCK)
}

async function mockSave(openOn: string | null): Promise<DisplaysResponse | null> {
  if (!DISPLAYS_MOCK) return null
  const { mockSaveOpenOn } = await import("./displays-mock")
  return mockSaveOpenOn(DISPLAYS_MOCK, openOn)
}

export async function fetchDisplays(): Promise<DisplaysResponse> {
  const mocked = await mockOrNull()
  if (mocked) return mocked
  const res = await apiFetch("/api/displays", { cache: "no-store" })
  const data = await res.json().catch(() => null)
  if (!res.ok) throw new Error(apiErrorMessage(data, `Couldn't load displays (${res.status}).`))
  return readDisplaysResponse(data)
}

export async function saveOpenOn(openOn: string | null): Promise<DisplaysResponse> {
  const mocked = await mockSave(openOn)
  if (mocked) return mocked
  const res = await apiFetch("/api/displays", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ openOn }),
  })
  const data = await res.json().catch(() => null)
  if (!res.ok) throw new Error(apiErrorMessage(data, `Couldn't save that setting (${res.status})`))
  return readDisplaysResponse(data)
}
