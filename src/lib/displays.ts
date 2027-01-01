import { listDisplays } from "@/lib/platform"
import { readStore, updateStore } from "@/lib/store"
import type { DisplaysResponse } from "@/lib/types"

/** Longest `openOn` the API accepts. Connector names and macOS display names are far shorter. */
export const OPEN_ON_MAX_LENGTH = 128

export type OpenOnParse = { ok: true; openOn: string | null } | { ok: false }

/**
 * `openOn` from a request or the store: `null` (automatic) or a non-empty
 * string of at most OPEN_ON_MAX_LENGTH characters. Anything else is rejected.
 */
export function parseOpenOn(value: unknown): OpenOnParse {
  if (value === null) return { ok: true, openOn: null }
  if (typeof value !== "string") return { ok: false }
  if (value.length === 0 || value.length > OPEN_ON_MAX_LENGTH) return { ok: false }
  return { ok: true, openOn: value }
}

/** Saved choice, or null when missing or unreadable. */
export function storedOpenOn(value: unknown): string | null {
  const parsed = parseOpenOn(value ?? null)
  return parsed.ok ? parsed.openOn : null
}

export async function displaysState(): Promise<DisplaysResponse> {
  const [displays, store] = await Promise.all([listDisplays(), readStore()])
  return { displays, openOn: storedOpenOn(store.policy.openOn) }
}

export async function saveOpenOn(openOn: string | null): Promise<DisplaysResponse> {
  await updateStore((store) => {
    store.policy.openOn = openOn
  })
  return displaysState()
}
