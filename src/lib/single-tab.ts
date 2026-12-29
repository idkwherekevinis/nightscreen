/**
 * One owner tab per origin. Dashboard and TV mode both claim through this, so
 * two tabs never poll or talk to the player at once.
 *
 * A new tab pings; the owner answers. No answer means this tab takes over.
 * Closing the owner does not promote anyone else. Reloading the owner keeps
 * the claim in sessionStorage. A duplicated tab copies that storage, so a
 * stored owner still pings: a "here" from the same id means this is the copy.
 * Without BroadcastChannel the check is skipped.
 */

export const SINGLE_TAB_CHANNEL = "nightscreen"
export const SINGLE_TAB_WAIT_MS = 300
export const SINGLE_TAB_OWNER_KEY = "nightscreen.tab-owner"
export const SINGLE_TAB_ID_KEY = "nightscreen.tab-id"

export type SingleTabRole = "checking" | "owner" | "blocked" | "moved" | "solo"

export type SingleTabMessage =
  | { type: "ping"; from: string }
  | { type: "here"; from: string }
  | { type: "claim"; from: string; takeover: boolean; at: number }

export type SingleTabSession = {
  start: () => void
  takeOver: () => void
  stop: () => void
  readonly role: SingleTabRole
}

type Options = {
  onRole: (role: SingleTabRole) => void
  waitMs?: number
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">
  BroadcastChannelImpl?: typeof BroadcastChannel | null
}

function memoryStorage(): Pick<Storage, "getItem" | "setItem" | "removeItem"> {
  const data = new Map<string, string>()
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value)
    },
    removeItem: (key) => {
      data.delete(key)
    },
  }
}

function tabStorage(storage?: Options["storage"]) {
  if (storage) return storage
  try {
    return sessionStorage
  } catch {
    return memoryStorage()
  }
}

function readId(storage: Pick<Storage, "getItem" | "setItem">) {
  try {
    const existing = storage.getItem(SINGLE_TAB_ID_KEY)
    if (existing) return existing
    const id = crypto.randomUUID()
    storage.setItem(SINGLE_TAB_ID_KEY, id)
    return id
  } catch {
    return crypto.randomUUID()
  }
}

function channelCtor(impl: Options["BroadcastChannelImpl"]) {
  if (impl === null) return undefined
  if (impl) return impl
  return typeof BroadcastChannel === "function" ? BroadcastChannel : undefined
}

export function openSingleTab(opts: Options): SingleTabSession {
  const storage = tabStorage(opts.storage)
  let id = readId(storage)
  const waitMs = opts.waitMs ?? SINGLE_TAB_WAIT_MS
  let role: SingleTabRole = "checking"
  let channel: BroadcastChannel | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let claimedAt = 0

  const mintId = () => {
    id = crypto.randomUUID()
    try {
      storage.setItem(SINGLE_TAB_ID_KEY, id)
    } catch {
      // The new id still lasts for this page even if storage is blocked.
    }
  }

  const setRole = (next: SingleTabRole) => {
    if (role === next) return
    role = next
    try {
      if (next === "owner" || next === "solo") storage.setItem(SINGLE_TAB_OWNER_KEY, id)
      else storage.removeItem(SINGLE_TAB_OWNER_KEY)
    } catch {
      // Storage can be blocked; the claim then lasts only while the page is open.
    }
    opts.onRole(next)
  }

  const post = (message: SingleTabMessage) => {
    channel?.postMessage(message)
  }

  const becomeOwner = (takeover: boolean) => {
    claimedAt = Date.now()
    try {
      storage.setItem(SINGLE_TAB_OWNER_KEY, id)
    } catch {
      // Same as setRole: keep going without persistence.
    }
    role = "owner"
    post({ type: "claim", from: id, takeover, at: claimedAt })
    opts.onRole("owner")
  }

  const onMessage = (event: MessageEvent<SingleTabMessage>) => {
    const msg = event.data
    if (!msg || typeof msg !== "object") return

    if (msg.type === "ping") {
      // Answer even when the ping carries our id: a duplicated tab copies it.
      if (role === "owner") post({ type: "here", from: id })
      return
    }

    if (msg.type === "here") {
      if (role === "checking") {
        clearTimeout(timer)
        if (msg.from === id) mintId()
        setRole("blocked")
      }
      return
    }

    if (msg.from === id) return

    if (msg.type !== "claim") return

    if (role === "checking") {
      clearTimeout(timer)
      setRole("blocked")
      return
    }

    if (role !== "owner") return

    if (msg.takeover) {
      setRole("moved")
      return
    }

    // Two tabs opened together: the earlier claim keeps the dashboard.
    if (msg.at < claimedAt || (msg.at === claimedAt && msg.from < id)) {
      setRole("moved")
    } else {
      post({ type: "here", from: id })
    }
  }

  return {
    start() {
      const Ctor = channelCtor(opts.BroadcastChannelImpl)
      if (!Ctor) {
        setRole("solo")
        return
      }
      channel = new Ctor(SINGLE_TAB_CHANNEL)
      channel.addEventListener("message", onMessage as EventListener)
      // A reload and a duplicated tab both start with the owner mark. Ping
      // first: silence means we are the reloaded owner; a same-id answer
      // means the original tab is still open.
      role = "checking"
      opts.onRole("checking")
      post({ type: "ping", from: id })
      timer = setTimeout(() => {
        if (role === "checking") becomeOwner(false)
      }, waitMs)
    },
    takeOver() {
      if (!channel) {
        setRole("solo")
        return
      }
      clearTimeout(timer)
      becomeOwner(true)
    },
    stop() {
      clearTimeout(timer)
      timer = undefined
      channel?.removeEventListener("message", onMessage as EventListener)
      channel?.close()
      channel = null
      // Leave the owner mark so a reload of this tab keeps the claim.
    },
    get role() {
      return role
    },
  }
}
