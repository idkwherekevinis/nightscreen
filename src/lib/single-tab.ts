/**
 * One owner tab per origin. Dashboard and TV mode both claim through this, so
 * two tabs never poll or talk to the player at once.
 *
 * The newest tab claims ownership as soon as it starts and shows the dashboard.
 * The previous owner moves aside. Reloading a tab claims again. A duplicated
 * tab copies sessionStorage, so a claim that carries our own id means the
 * original is still open: the copy mints a fresh id and the original moves
 * aside. A moved tab that is focused or shown again asks whether an owner is
 * still alive, and takes over only when nobody answers. Without
 * BroadcastChannel the check is skipped.
 */

export const SINGLE_TAB_CHANNEL = "nightscreen"
export const SINGLE_TAB_OWNER_KEY = "nightscreen.tab-owner"
export const SINGLE_TAB_ID_KEY = "nightscreen.tab-id"
export const SINGLE_TAB_RESUME_MS = 300

export type SingleTabRole = "owner" | "moved" | "solo"

export type SingleTabMessage =
  | { type: "claim"; from: string; at: number }
  | { type: "ping"; from: string }
  | { type: "here"; from: string }

export type SingleTabSession = {
  start: () => void
  takeOver: () => void
  resume: () => void
  stop: () => void
  readonly role: SingleTabRole
}

type Options = {
  onRole: (role: SingleTabRole) => void
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">
  BroadcastChannelImpl?: typeof BroadcastChannel | null
  resumeMs?: number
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
  let role: SingleTabRole = "owner"
  let channel: BroadcastChannel | null = null
  let claimedAt = 0
  let resumeTimer: ReturnType<typeof setTimeout> | undefined
  const resumeMs = opts.resumeMs ?? SINGLE_TAB_RESUME_MS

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

  const becomeOwner = () => {
    claimedAt = Date.now()
    role = "owner"
    try {
      storage.setItem(SINGLE_TAB_OWNER_KEY, id)
    } catch {
      // Same as setRole: keep going without persistence.
    }
    post({ type: "claim", from: id, at: claimedAt })
    opts.onRole("owner")
  }

  const onMessage = (event: MessageEvent<SingleTabMessage>) => {
    const msg = event.data
    if (!msg || typeof msg !== "object") return

    if (msg.type === "ping") {
      if (role === "owner") post({ type: "here", from: id })
      return
    }

    if (msg.type === "here") {
      // A live owner answered, so a moved tab must not take over.
      if (role === "moved") {
        clearTimeout(resumeTimer)
        resumeTimer = undefined
        return
      }
      // The original tab answered a claim that reused its id. This page is the copy.
      if (msg.from === id && role === "owner") {
        mintId()
        becomeOwner()
      }
      return
    }

    if (msg.type !== "claim") return

    if (msg.from === id) {
      // BroadcastChannel does not echo to the sender, so this claim is a duplicate.
      if (role === "owner") {
        post({ type: "here", from: id })
        setRole("moved")
      }
      return
    }

    if (role !== "owner") return

    // A claim stamped at the same millisecond is the newer tab: it started
    // after we were already listening, or both tabs opened together.
    if (msg.at >= claimedAt) setRole("moved")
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
      becomeOwner()
    },
    takeOver() {
      if (!channel) {
        setRole("solo")
        return
      }
      clearTimeout(resumeTimer)
      resumeTimer = undefined
      becomeOwner()
    },
    resume() {
      if (role !== "moved" || !channel) return
      clearTimeout(resumeTimer)
      post({ type: "ping", from: id })
      resumeTimer = setTimeout(() => {
        resumeTimer = undefined
        if (role === "moved") becomeOwner()
      }, resumeMs)
    },
    stop() {
      clearTimeout(resumeTimer)
      resumeTimer = undefined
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
