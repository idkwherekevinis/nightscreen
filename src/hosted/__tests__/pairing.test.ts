import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { MATCH_PATTERN } from "@/lib/pairing"
import { PairView } from "../pair-screen"
import { createPairing, newMatch, type Pairing } from "../pairing"
import { apiError, fakeBrowser, fakeFetch, refused } from "./browser"

const BASE = "http://localhost:3847"
const onPaired = vi.fn()
const onUnreachable = vi.fn()
const popup = { closed: false, location: { href: "about:blank" }, focus: vi.fn(), close: vi.fn() }
const open = vi.fn<() => typeof popup | null>()

beforeEach(() => {
  vi.useFakeTimers()
  Object.assign(fakeBrowser().window, { open })
  popup.location.href = "about:blank"
  open.mockReturnValue(popup)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

const started = () => Response.json({ id: "first", expiresAt: new Date(Date.now() + 120_000).toISOString() })
const waiting = () => Response.json({ state: "waiting" }, { status: 202 })
const paired = () => Response.json({ token: "abc", expiresAt: null })

/** A server answering start, then each confirm with the next of `confirms`. */
function server(confirms: (() => Response)[], start: () => Response = started) {
  const sent: { path: string; body: Record<string, string> }[] = []
  fakeFetch(({ url, init }) => {
    const path = url.pathname.split("/").pop()!
    sent.push({ path, body: JSON.parse(String(init.body)) })
    if (path === "start") return start()
    return (confirms.shift() ?? waiting)()
  })
  const pairing = createPairing({ base: BASE, onPaired, onUnreachable })
  return { pairing, sent }
}

async function run(pairing: ReturnType<typeof createPairing>) {
  void pairing.start()
  await vi.advanceTimersByTimeAsync(1000)
}

it("makes match codes the server accepts", () => {
  for (let i = 0; i < 200; i++) expect(newMatch()).toMatch(MATCH_PATTERN)
})

it("requests nothing and opens nothing before a click", () => {
  const { sent } = server([])
  expect(sent).toHaveLength(0)
  expect(open).not.toHaveBeenCalled()
})

it("opens the window at once, and sends it to Nightscreen only after start answers", async () => {
  const { pairing } = server([])
  void pairing.start()
  expect(open).toHaveBeenCalledOnce()
  expect(popup.location.href).toBe("about:blank")
  await vi.advanceTimersByTimeAsync(0)
  expect(popup.location.href).toBe(`${BASE}/`)
  pairing.stop()
})

it("shows the match it sent, and pairs after waiting for approval", async () => {
  let resolve = () => {}
  onPaired.mockReturnValue(new Promise<void>((done) => (resolve = done)))
  const { pairing, sent } = server([waiting, paired])
  void pairing.start()
  await vi.advanceTimersByTimeAsync(0)
  expect(pairing.store.get()).toEqual({ step: "waiting", match: sent[0]!.body.match, blocked: false })
  expect(onPaired).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(500)
  expect(onPaired).toHaveBeenCalledWith("abc")
  expect(sent.slice(1).map((s) => s.body)).toEqual([{ id: "first" }, { id: "first" }])
  resolve()
  await vi.advanceTimersByTimeAsync(0)
  expect(pairing.store.get()).toEqual({ step: "connect", busy: false })
})

it("still pairs when the browser blocked the window", async () => {
  open.mockReturnValue(null)
  const { pairing } = server([waiting, paired])
  void pairing.start()
  await vi.advanceTimersByTimeAsync(0)
  expect(pairing.store.get()).toMatchObject({ step: "waiting", blocked: true })
  await vi.advanceTimersByTimeAsync(500)
  expect(onPaired).toHaveBeenCalledWith("abc")
})

it.each([
  [410, "code_expired", "ended"],
  [403, "origin_not_allowed", "refused"],
  [500, "internal_error", "refused"],
])("shows a %s confirm as its own state", async (status, code, step) => {
  const { pairing } = server([() => apiError(status, code)])
  await run(pairing)
  expect(pairing.store.get()).toEqual({ step })
  expect(onPaired).not.toHaveBeenCalled()
})

it("waits as long as the server says when there were too many tries, and closes the window", async () => {
  const { pairing } = server([], () => apiError(429, "rate_limited", { retryAfterSeconds: 42 }))
  const before = Date.now()
  await pairing.start()
  expect(pairing.store.get()).toEqual({ step: "limited", until: before + 42_000 })
  expect(popup.close).toHaveBeenCalled()
})

it("looks for Nightscreen again when nobody answers, and closes the window", async () => {
  fakeFetch(refused)
  const pairing = createPairing({ base: BASE, onPaired, onUnreachable })
  await pairing.start()
  expect(onUnreachable).toHaveBeenCalledOnce()
  expect(popup.close).toHaveBeenCalled()
  expect(pairing.store.get()).toEqual({ step: "connect", busy: false })
})

it("ignores a second click while one is under way", async () => {
  const { pairing, sent } = server([])
  void pairing.start()
  void pairing.start()
  await vi.advanceTimersByTimeAsync(0)
  void pairing.start()
  expect(open).toHaveBeenCalledOnce()
  expect(sent.filter((s) => s.path === "start")).toHaveLength(1)
  pairing.stop()
})

it("stops asking once stopped", async () => {
  const { pairing, sent } = server([])
  await run(pairing)
  const asked = sent.length
  expect(asked).toBeGreaterThan(1)
  pairing.stop()
  await vi.advanceTimersByTimeAsync(5000)
  expect(sent).toHaveLength(asked)
  expect(onUnreachable).not.toHaveBeenCalled()
})

describe("PairView", () => {
  const render = (now: Pairing, again = false) =>
    renderToStaticMarkup(createElement(PairView, { now, again, base: BASE, byUser: false, onStart: () => {} }))
  const text = (html: string) => html.replace(/<[^>]+>/g, "")

  it.each<[string, Pairing, string]>([
    ["connect", { step: "connect", busy: false }, "Connect to Nightscreen"],
    ["busy", { step: "connect", busy: true }, "Connecting…"],
    ["waiting", { step: "waiting", match: "ABC234", blocked: false }, "Approve it in the small window"],
    ["blocked", { step: "waiting", match: "ABC234", blocked: true }, "Your browser blocked the window. Open localhost:3847 to approve."],
    ["limited", { step: "limited", until: Date.now() + 60_000 }, "Too many tries. Wait a little."],
    ["limit over", { step: "limited", until: 0 }, "You can try again now."],
    ["ended", { step: "ended" }, "That wasn&#x27;t approved in time, or it was declined."],
    ["refused", { step: "refused" }, "didn&#x27;t accept the connection"],
  ])("%s, with nothing to type", (_name, now, expected) => {
    const html = render(now)
    expect(text(html)).toContain(expected)
    expect(html).not.toContain("<input")
  })

  it.each([false, true])("shows the match and a way to open Nightscreen (blocked: %s)", (blocked) => {
    const html = render({ step: "waiting", match: "ABC234", blocked })
    expect(text(html)).toContain("ABC234")
    expect(html).toContain(`href="${BASE}"`)
  })

  it("says again when this browser was paired before", () => {
    expect(text(render({ step: "ended" }, true))).toContain("Connect again")
  })
})
