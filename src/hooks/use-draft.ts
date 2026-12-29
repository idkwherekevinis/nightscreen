import { useEffect, useState } from "react"
import { useSession } from "@/components/session"

const PREFIX = "nightscreen.draft."

function readDraft<T>(key: string): T | undefined {
  try {
    const saved = sessionStorage.getItem(PREFIX + key)
    return saved === null ? undefined : (JSON.parse(saved) as T)
  } catch {
    return undefined
  }
}

function writeDraft(key: string, value: unknown) {
  try {
    if (value === undefined) sessionStorage.removeItem(PREFIX + key)
    else sessionStorage.setItem(PREFIX + key, JSON.stringify(value))
  } catch {
    // Storage can be blocked; the draft then lasts until the page closes.
  }
}

/** Anything typed on this page and not saved yet. */
export function hasDrafts(): boolean {
  try {
    return Object.keys(sessionStorage).some((key) => key.startsWith(PREFIX))
  } catch {
    return false
  }
}

/** Forgets a form's drafts, once it is saved or cancelled. */
export function clearDrafts(form: string) {
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(`${PREFIX}${form}.`)) sessionStorage.removeItem(key)
    }
  } catch {
    // Nothing was stored.
  }
}

/**
 * useState that survives a reload of the hosted site, for text that isn't
 * saved yet. On the local pages it is plain useState. Never use it for a PIN,
 * a token or an addon link (those can hold a key).
 */
export function useDraft<T>(key: string, initial: T) {
  const hosted = useSession() !== null
  const [value, setValue] = useState<T>(() => (hosted ? readDraft<T>(key) : undefined) ?? initial)
  const [blank] = useState(() => JSON.stringify(initial))
  useEffect(() => {
    if (hosted) writeDraft(key, JSON.stringify(value) === blank ? undefined : value)
  }, [hosted, key, value, blank])
  return [value, setValue] as const
}
