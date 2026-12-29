/** Changes that were sent but not answered, and finding out what became of them. */
import { readApiError } from "@/lib/api"
import type { WriteReceipt } from "@/lib/local-api-contract"
import { createStore } from "./store"

export type Write = {
  key: string
  label: string
  at: number
  state: "sending" | "unconfirmed" | "checking" | "running" | "unknown" | "failed" | "saved"
  /** Why it failed, in the server's words. */
  message?: string
}

const STORAGE_KEY = "nightscreen.unconfirmed-writes"
/** The server keeps receipts for a day. */
const RECEIPT_MS = 24 * 60 * 60 * 1000

const LABELS: [RegExp, string][] = [
  [/^POST \/api\/(tv|player)$/, "Playback"],
  [/^POST \/api\/screen$/, "Screen"],
  [/^PUT \/api\/policy$/, "Settings"],
  [/^\S+ \/api\/sources$/, "Stream sources"],
  [/^\S+ \/api\/channels/, "Channels"],
  [/^POST \/api\/shelf$/, "Shelf import"],
  [/^\S+ \/api\/shows/, "Your shelf"],
  [/^PUT \/api\/access$/, "Wi-Fi access"],
  [/^\S+ \/api\/setup\//, "Setup"],
]

export function describeWrite(method: string, path: string): string {
  return LABELS.find(([pattern]) => pattern.test(`${method} ${path}`))?.[1] ?? "Change"
}

export function settle(write: Write, receipt: WriteReceipt): Write {
  switch (receipt.state) {
    case "pending":
      return { ...write, state: "running" }
    case "unknown":
      return { ...write, state: "unknown" }
    case "not_received":
      return { ...write, state: "failed", message: "Nightscreen never got it, so nothing changed." }
    case "completed":
      return receipt.status < 400
        ? { ...write, state: "saved" }
        : { ...write, state: "failed", message: readApiError(receipt.body)?.message }
  }
}

export function createWrites() {
  const store = createStore<Write[]>(restore())

  function save(next: Write[]) {
    store.set(next)
    try {
      // The key and a name only: no request bodies, which can hold a PIN.
      const open = next.filter((w) => w.state !== "saved" && w.state !== "failed")
      if (open.length) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(open))
      else sessionStorage.removeItem(STORAGE_KEY)
    } catch {
      // Storage can be blocked; the list then lasts until the page closes.
    }
  }

  const update = (key: string, patch: (write: Write) => Write) =>
    save(store.get().map((write) => (write.key === key ? patch(write) : write)))

  return {
    store,
    start(label: string): string {
      const key = crypto.randomUUID()
      save([...store.get(), { key, label, at: Date.now(), state: "sending" }])
      return key
    },
    remove: (key: string) => save(store.get().filter((write) => write.key !== key)),
    unconfirmed: (key: string) => update(key, (write) => (write.state === "sending" ? { ...write, state: "unconfirmed" } : write)),
    /** Receipts belong to one pairing: without it, nobody can say what happened. */
    abandon: () =>
      save(store.get().map((w) => (w.state === "saved" || w.state === "failed" ? w : { ...w, state: "unknown" }))),
    /** Asks for the receipts. Never sends a change again. */
    async check(ask: (key: string) => Promise<WriteReceipt>, only?: string): Promise<void> {
      const open = store.get().filter(
        (w) => (w.state === "unconfirmed" || w.state === "running") && (!only || w.key === only),
      )
      await Promise.all(
        open.map(async ({ key }) => {
          update(key, (write) => ({ ...write, state: "checking" }))
          try {
            const receipt = await ask(key)
            update(key, (write) => (write.state === "checking" ? settle(write, receipt) : write))
          } catch {
            update(key, (write) => (write.state === "checking" ? { ...write, state: "unconfirmed" } : write))
          }
        }),
      )
    },
  }
}

export type Writes = ReturnType<typeof createWrites>

/** What an earlier load of this tab never heard back about. */
function restore(): Write[] {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "[]") as Write[]
    return saved.map((write) => ({
      ...write,
      state: write.state === "unknown" || Date.now() - write.at > RECEIPT_MS ? "unknown" : "unconfirmed",
    }))
  } catch {
    return []
  }
}
