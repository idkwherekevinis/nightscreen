/**
 * The hosted site's connection to Nightscreen on this computer: which screen
 * shows, when to look again, and the transport the dashboard's requests use.
 */
import { NOT_SENT, UNCONFIRMED, readApiError, type ApiTransport } from "@/lib/api"
import type { HostedStatus, WriteReceipt } from "@/lib/local-api-contract"
import { statusHasLineup } from "@/lib/lineup-ready"
import { SETUP_TOKEN_HEADER, type ActionResponse } from "@/lib/setup-contract"
import {
  API_VERSION_HEADER,
  CLIENT_API_VERSION,
  compatibility,
  discover,
  fetchLocal,
  localPermission,
  onPermissionChange,
  type Found,
} from "./local-server"
import { createLiveness, type Answer, type Phase } from "./liveness"
import { forgetToken, isTokenKey, readToken, saveToken } from "./pairing-token"
import { createStore } from "./store"
import { createWrites, describeWrite } from "./writes"

export type View =
  | "phone"
  | "looking"
  | "prompt"
  | "denied"
  | "offline"
  | "pair"
  | "pair-again"
  | "update"
  | "reload"
  /** The browser said it is blocking. */
  | "blocked"
  /** Nightscreen went away after the dashboard opened. */
  | "disconnected"
  /** The visitor opened the browser help themselves. */
  | "browser-help"
  | "dashboard"

/** Once the dashboard has loaded, trouble shows in a banner over it. */
export type Link = "ok" | "blocked" | "outdated" | "restored"

export type Connection = {
  view: View
  link: Link
  /** The dashboard's first data. Set once; the dashboard stays mounted after. */
  initial: HostedStatus | null
  found: Found | null
  /** A check the visitor asked for is running. */
  checking: boolean
  /** That check found nothing. */
  retryFailed: boolean
  /** The browser is about to ask for permission. */
  prompting: boolean
  /** The last change of screen came from a click, so focus may move. */
  byUser: boolean
  /** The browser won't keep the pairing after this tab. */
  forgetful: boolean
  epoch: number
}

type Outcome =
  | { kind: "nothing" }
  | { kind: "blocked" }
  | { kind: "prompt" }
  | { kind: "denied" }
  | { kind: "update" | "reload" | "pair" | "pair-again"; found: Found }
  | { kind: "ready"; found: Found; status: HostedStatus }

const LOAD_MS = 5000
const READ_MS = 15_000
/** Starting playback looks for a stream first, which can be slow. */
const WRITE_MS = 60_000
/** git pull, npm ci and the production build on an older copy. */
export const UPDATE_MS = 15 * 60_000
const UPDATE_POLL_MS = 2000
/** After `ok`, the old copy waits 800ms, then 1.5s more before starting again. */
export const UPDATE_RESTART_MS = 15_000
const PROBE_MS = 4000
const LONG_MS = 2 * 60_000
const SLOW_MS = 10_000
const OFFLINE_MS = 3000
const RESTORED_MS = 3000

export function createConnection({ phone }: { phone: boolean }) {
  const store = createStore<Connection>({
    view: phone ? "phone" : "looking",
    link: "ok",
    initial: null,
    found: null,
    checking: false,
    retryFailed: false,
    prompting: false,
    byUser: false,
    forgetful: false,
    epoch: 0,
  })
  const writes = createWrites()
  const patch = (next: Partial<Connection>) => store.set({ ...store.get(), ...next })

  let running: AbortController | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let noticeTimer: ReturnType<typeof setTimeout> | undefined
  let waitingSince = 0
  let cspBlocked = false
  const liveness = createLiveness({ probe, onAnswer })
  let updateJob: Promise<ActionResponse> | null = null

  // Here rather than at each patch, so no change of screen can forget it.
  store.subscribe(() => {
    const { view, link } = store.get()
    if (view === "dashboard" && isUp(link)) liveness.start()
    else if (view === "disconnected") liveness.start("disconnected")
    else liveness.stop()
  })

  function headers(base: string): Record<string, string> {
    return {
      [API_VERSION_HEADER]: String(CLIENT_API_VERSION),
      [SETUP_TOKEN_HEADER]: readToken(base) ?? "",
    }
  }

  async function probe(): Promise<Answer> {
    const base = store.get().found?.base
    if (!base) return "down"
    const res = await fetchLocal(`${base}/api/version`, {
      headers: headers(base),
      signal: AbortSignal.timeout(PROBE_MS),
    })
    if (res.status === 401 || res.status === 403) return "unpaired"
    return res.ok ? "alive" : "down"
  }

  function onAnswer(phase: Phase) {
    const { view, found } = store.get()
    if (!found) return
    if (phase === "disconnected") patch({ view: "disconnected", link: "ok", byUser: false })
    if (phase === "unpaired") {
      dropToken(found.base)
      patch({ view: "pair-again", byUser: false })
    }
    if (phase !== "connected") return
    // /api/version never rejects a token, so coming back takes a check that reads /api/status with it.
    if (view === "disconnected") void check("auto")
    else if (writes.store.get().some((write) => write.state === "unconfirmed")) {
      void checkWrites(found.base).then(refresh)
    }
  }

  async function look(signal: AbortSignal): Promise<Outcome> {
    const permission = await localPermission()
    if (permission === "denied") return { kind: "denied" }
    patch({ prompting: permission === "prompt" })
    cspBlocked = false
    const found = await discover(signal, store.get().found?.base)
    if (!found) {
      const again = await localPermission()
      if (again === "denied") return { kind: "denied" }
      // A pending prompt hides the server, so that is not "isn't running".
      if (again === "prompt" || permission === "prompt") return { kind: "prompt" }
      return { kind: cspBlocked ? "blocked" : "nothing" }
    }
    const fit = compatibility(found)
    if (fit !== "ok") return { kind: fit === "update-app" ? "update" : "reload", found }
    if (!readToken(found.base)) return { kind: "pair", found }

    const limit = AbortSignal.any([signal, AbortSignal.timeout(LOAD_MS)])
    try {
      if (store.get().initial) await checkWrites(found.base)
      const res = await fetchLocal(`${found.base}/api/status`, { headers: headers(found.base), signal: limit })
      const data: unknown = await res.json()
      if (res.ok) return { kind: "ready", found, status: data as HostedStatus }
      const code = readApiError(data)?.code
      if (code === "api_incompatible") return { kind: "update", found }
      if (isRejection(code)) {
        dropToken(found.base)
        return { kind: "pair-again", found }
      }
      if (code === "pairing_required") return { kind: "pair", found }
    } catch {
      // It answered once and then stopped: the same as not finding it.
    }
    return { kind: "nothing" }
  }

  function apply(outcome: Outcome, manual: boolean) {
    const now = store.get()
    const loaded = now.initial !== null
    const base = { checking: false, byUser: manual, prompting: false }
    switch (outcome.kind) {
      case "ready": {
        const back = !isUp(now.link)
        patch({
          ...base,
          view: "dashboard",
          found: outcome.found,
          initial: now.initial ?? outcome.status,
          link: back ? "restored" : now.link,
          retryFailed: false,
          epoch: now.epoch + 1,
        })
        if (back) {
          clearTimeout(noticeTimer)
          noticeTimer = setTimeout(() => {
            if (store.get().link === "restored") patch({ link: "ok" })
          }, RESTORED_MS)
        }
        if (!loaded) void checkWrites(outcome.found.base).then(refresh)
        return
      }
      case "pair":
      case "pair-again":
        // Don't restart a pairing that is already on screen.
        if (now.view === "pair" || now.view === "pair-again") return patch({ ...base, found: outcome.found })
        return patch({ ...base, view: outcome.kind, found: outcome.found, retryFailed: false })
      case "update":
        return patch({ ...base, view: "update", found: outcome.found, retryFailed: manual && now.view === "update" })
      case "reload":
        if (loaded) return patch({ ...base, view: "dashboard", link: "outdated", found: outcome.found })
        return patch({ ...base, view: "reload", found: outcome.found })
      case "blocked":
        if (loaded) return patch({ ...base, view: "dashboard", link: "blocked", retryFailed: manual })
        return patch({ ...base, view: "blocked", retryFailed: manual && now.view === "blocked" })
      case "prompt":
        if (!loaded) return patch({ ...base, view: "prompt", prompting: true, retryFailed: false })
        return patch({ ...base, view: "dashboard", link: "blocked", retryFailed: manual })
      case "denied":
        if (!loaded) return patch({ ...base, view: "denied", retryFailed: false })
        return patch({ ...base, view: "dashboard", link: "blocked", retryFailed: manual })
      case "nothing":
        // These stay put while Nightscreen is away: one is being updated, the
        // other is help for exactly this.
        if (now.view === "update" || now.view === "browser-help") return patch({ ...base, retryFailed: manual })
        if (!loaded) return patch({ ...base, view: "offline", retryFailed: manual })
        if (now.view === "dashboard" && isUp(now.link)) {
          patch(base)
          return liveness.requestFailed()
        }
        return patch({ ...base, view: "disconnected", link: "ok", retryFailed: manual })
    }
  }

  /** How long until the next automatic check, or null when none is due. */
  function delay(): number | null {
    const { view } = store.get()
    if (view === "offline" || view === "update" || view === "prompt") {
      return Date.now() - waitingSince < LONG_MS ? OFFLINE_MS : SLOW_MS
    }
    return null
  }

  function schedule() {
    clearTimeout(timer)
    const ms = delay()
    if (ms === null || document.hidden) return
    timer = setTimeout(() => void check("auto"), ms)
  }

  async function check(how: "first" | "manual" | "auto") {
    const before = store.get()
    if (before.view === "phone") return
    if (running && how === "auto") return
    clearTimeout(timer)
    running?.abort()
    const controller = new AbortController()
    running = controller
    if (how === "manual") patch({ checking: true, retryFailed: false })
    const outcome = await look(controller.signal)
    if (running !== controller) return // A newer check took over.
    running = null
    apply(outcome, how === "manual")
    if (store.get().view !== before.view) waitingSince = Date.now()
    schedule()
  }

  const refresh = () => patch({ epoch: store.get().epoch + 1 })

  async function checkWrites(base: string, only?: string) {
    await writes.check(async (key) => {
      const res = await fetchLocal(`${base}/api/requests/${encodeURIComponent(key)}`, {
        headers: headers(base),
        signal: AbortSignal.timeout(LOAD_MS),
      })
      if (!res.ok) throw new Error("No receipt")
      return (await res.json()) as WriteReceipt
    }, only)
    for (const { key, state } of writes.store.get()) {
      if (state === "saved") setTimeout(() => writes.remove(key), RESTORED_MS)
    }
  }

  function dropToken(base: string) {
    forgetToken(base)
    writes.abandon()
  }

  /** What the dashboard's components call instead of fetch. */
  const transport: ApiTransport = async (path, init = {}) => {
    const { found, link, view } = store.get()
    const method = (init.method ?? "GET").toUpperCase()
    const isWrite = method !== "GET"
    if (!found || view !== "dashboard" || !isUp(link)) {
      throw new Error(isWrite ? NOT_SENT : "Nightscreen isn't connected.")
    }

    const sent = new Headers(init.headers)
    for (const [name, value] of Object.entries(headers(found.base))) sent.set(name, value)
    const key = isWrite ? writes.start(describeWrite(method, path.split("?")[0])) : null
    let body = init.body
    if (key) {
      sent.set("Idempotency-Key", key)
      if (method !== "DELETE") {
        sent.set("Content-Type", "application/json")
        body ??= "{}"
      }
    }

    let res: Response
    try {
      const update = isWrite && path.split("?")[0] === "/api/setup/update"
      const limit = AbortSignal.timeout(update ? UPDATE_MS : isWrite ? WRITE_MS : READ_MS)
      const answer = await fetchLocal(found.base + path, {
        ...init,
        body,
        headers: sent,
        signal: init.signal ? AbortSignal.any([init.signal, limit]) : limit,
      })
      // Read it all here, so a connection cut halfway counts as no answer.
      res = new Response(await answer.blob(), { status: answer.status, headers: answer.headers })
    } catch (err) {
      if (!init.signal?.aborted) liveness.requestFailed()
      if (key) {
        writes.unconfirmed(key)
        throw new Error(UNCONFIRMED)
      }
      throw err
    }
    const code = res.ok ? undefined : readApiError(await res.clone().json().catch(() => null))?.code
    if (key && code === "request_in_progress") {
      // Browsers can resend a request by themselves when a connection breaks.
      // The first copy is still running, so its receipt has the answer.
      writes.unconfirmed(key)
      throw new Error(UNCONFIRMED)
    }
    if (key) writes.remove(key)
    if (!res.ok) {
      if (isRejection(code)) {
        dropToken(found.base)
        patch({ view: "pair-again", byUser: false })
        throw new Error(NOT_SENT)
      }
      if (code === "pairing_required") {
        patch({ view: "pair", byUser: false })
        throw new Error(NOT_SENT)
      }
      if (code === "api_incompatible") void check("auto")
    }
    return res
  }

  async function waitForUpdate(): Promise<ActionResponse> {
    const { found } = store.get()
    if (!found) return { state: "error", log: "Nightscreen isn't connected." }
    const base = found.base
    const started = Date.now()
    const before = await readStatus()
    const lineupWasMissing = before !== null && !statusHasLineup(before)
    let sawDown = false
    let dropped = false
    let inProgress = false
    let okAt = 0
    let postSettled = false
    const job: { finished: ActionResponse | null } = { finished: null }

    const post = fetchLocal(`${base}/api/setup/update`, {
      method: "POST",
      headers: {
        ...headers(base),
        "Content-Type": "application/json",
        "Idempotency-Key": crypto.randomUUID(),
      },
      body: "{}",
      signal: AbortSignal.timeout(UPDATE_MS),
    })
      .then(async (res) => {
        const body = (await res.json().catch(() => null)) as
          | (ActionResponse & { error?: { message?: string } })
          | null
        if (readApiError(body)?.code === "request_in_progress") {
          inProgress = true
          return
        }
        if (body?.state === "error" || !res.ok || body?.state !== "ok") {
          job.finished = {
            state: "error",
            log: body?.log || readApiError(body)?.message || "The update didn't finish.",
          }
          return
        }
        job.finished = { state: "ok", log: body.log ?? "" }
        okAt = Date.now()
      })
      .catch(() => {
        // A dropped POST is not proof the copy went down or that the update ran.
        dropped = true
      })
      .finally(() => {
        postSettled = true
      })

    while (Date.now() - started < UPDATE_MS) {
      if (job.finished?.state === "error") return job.finished
      const alive = await answers(base)
      if (postSettled && !alive) sawDown = true
      if (alive && (await updateCameBack())) {
        await check("auto")
        return job.finished ?? { state: "ok", log: "" }
      }
      await (postSettled
        ? wait(UPDATE_POLL_MS)
        : Promise.race([wait(UPDATE_POLL_MS), post.then(() => undefined, () => undefined)]))
    }
    await post.catch(() => undefined)
    return { state: "error", log: job.finished?.log || "The update didn't finish. Nightscreen didn't come back." }

    async function updateCameBack(): Promise<boolean> {
      if (job.finished?.state === "ok") {
        return sawDown || Date.now() - okAt >= UPDATE_RESTART_MS
      }
      if (!dropped && !inProgress) return false
      if (sawDown) return true
      return lineupWasMissing && statusHasLineup(await readStatus())
    }

    async function readStatus(): Promise<unknown> {
      try {
        const res = await fetchLocal(`${base}/api/status`, {
          headers: headers(base),
          signal: AbortSignal.timeout(PROBE_MS),
        })
        if (!res.ok) return null
        return await res.json()
      } catch {
        return null
      }
    }
  }

  function wake() {
    void liveness.check()
    if (document.hidden) return clearTimeout(timer)
    const { view, link } = store.get()
    const waiting =
      delay() !== null || view === "blocked" || view === "denied" || view === "browser-help" || link === "blocked"
    if (waiting) void check("auto")
  }

  return {
    store,
    writes,
    transport,
    retry: () => check("manual"),
    /** Starts looking, and keeps up with the browser. Call once. */
    start() {
      if (phone) return
      waitingSince = Date.now()
      void check("first")
      document.addEventListener("visibilitychange", wake)
      window.addEventListener("focus", wake)
      window.addEventListener("online", wake)
      onPermissionChange(() => void check("auto"))
      document.addEventListener("securitypolicyviolation", (event) => {
        if (/^http:\/\/(localhost|127\.0\.0\.1)/.test(event.blockedURI)) cspBlocked = true
      })
      // Another tab of this site paired, or learned its pairing was revoked.
      window.addEventListener("storage", (event) => {
        const { found, view, initial } = store.get()
        if (!isTokenKey(event.key) || !found) return
        writes.abandon()
        if (readToken(found.base)) {
          if (view === "pair" || view === "pair-again") void check("auto")
        } else if (initial) {
          patch({ view: "pair-again", byUser: false })
        }
      })
    },
    showBrowserHelp: () => patch({ view: "browser-help", byUser: true, retryFailed: false }),
    showInstall() {
      patch({ view: "offline", byUser: true, retryFailed: false })
      waitingSince = Date.now()
      schedule()
    },
    /** Pairing worked: keep the token and open the dashboard. */
    paired(token: string) {
      const { found } = store.get()
      if (!found) return
      writes.abandon()
      patch({ forgetful: !saveToken(found.base, token) })
      return check("manual")
    },
    /** Pairing found nobody home. */
    lookAgain: () => check("auto"),
    checkWrite(key: string) {
      const { found } = store.get()
      if (found) return checkWrites(found.base, key).then(refresh)
    },
    /** Update progress, which works even when the versions don't match. */
    async update(method: "GET" | "POST"): Promise<Response | null> {
      const { found } = store.get()
      if (!found) return null
      try {
        return await fetchLocal(`${found.base}/api/setup/update`, {
          method,
          headers: {
            ...headers(found.base),
            ...(method === "POST"
              ? { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() }
              : {}),
          },
          body: method === "POST" ? "{}" : undefined,
          signal: AbortSignal.timeout(LOAD_MS),
        })
      } catch {
        return null // Expected while it restarts.
      }
    },
    /**
     * Older copies run a synchronous update that can last several minutes.
     * Keep waiting while that rebuild is going, then until the app answers again.
     */
    async runUpdate(): Promise<ActionResponse> {
      if (updateJob) return updateJob
      updateJob = waitForUpdate().finally(() => {
        updateJob = null
      })
      return updateJob
    },
  }
}

async function answers(base: string): Promise<boolean> {
  try {
    const res = await fetchLocal(`${base}/api/version`, { signal: AbortSignal.timeout(PROBE_MS) })
    return res.ok
  } catch {
    return false
  }
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export type ConnectionController = ReturnType<typeof createConnection>

const isUp = (link: Link) => link === "ok" || link === "restored"

/** Only these mean the saved token itself is no good. */
function isRejection(code: string | undefined): boolean {
  return code === "pairing_invalid" || code === "pairing_revoked"
}
