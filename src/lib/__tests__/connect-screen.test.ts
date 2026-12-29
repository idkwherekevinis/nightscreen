import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { cardFor, createApproveCard, type Card } from "@/components/approve-card"
import { ConnectScreen, ConnectView } from "@/components/connect-screen"
import { fakeBrowser, fakeFetch } from "@/hosted/__tests__/browser"
import type { PendingPairingResponse } from "@/lib/local-api-contract"

const SITE = "https://nightscreen.wherekevin.is"

const pending = (version = "a-1", match: string | null = "ABC234", pairedBrowsers = 0): PendingPairingResponse => ({
  version,
  state: "pending",
  code: "XYZ789",
  match,
  expiresAt: new Date(Date.now() + 90_000).toISOString(),
  origin: SITE,
  pairedBrowsers,
})

const ended = (
  state: "idle" | "paired" | "cancelled" | "expired",
  pairedBrowsers = 0,
  version = "a-2",
): PendingPairingResponse => ({ version, state, pairedBrowsers })

const request: Card = {
  step: "request",
  version: "a-1",
  match: "ABC234",
  host: "nightscreen.wherekevin.is",
  busy: false,
  failed: false,
}

describe("cardFor", () => {
  const looking: Card = { step: "looking" }
  const idle: Card = { step: "idle" }
  it.each<[string, Card, PendingPairingResponse, Card]>([
    ["first visit", looking, ended("idle"), idle],
    ["already paired, on load", looking, ended("idle", 1), { step: "leaving" }],
    ["a request, on load", looking, pending("a-1", "ABC234", 1), request],
    ["a request with nothing to compare", idle, pending("a-1", null), idle],
    ["just paired", { step: "approved" }, ended("paired", 1), { step: "leaving" }],
    ["paired, then disconnected", looking, ended("paired"), idle],
    ["another browser still paired", idle, ended("cancelled", 1), idle],
    ["the shown request expiring", request, ended("expired"), { step: "expired" }],
    ["an approval never collected", { step: "approved" }, ended("expired"), { step: "expired" }],
    ["an expiry nobody saw", idle, ended("expired"), idle],
    ["already on the way out", { step: "leaving" }, pending(), { step: "leaving" }],
  ])("%s", (_name, before, next, expected) => {
    expect(cardFor(before, next)).toEqual(expected)
  })
})

describe("the approve card", () => {
  const close = vi.fn()
  const replace = vi.fn()
  let abort: AbortController

  beforeEach(() => {
    vi.useFakeTimers()
    Object.assign(fakeBrowser().window, { close, location: { replace } })
    abort = new AbortController()
  })
  afterEach(() => {
    abort.abort()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.resetAllMocks()
  })

  /** A card following the server; `push` answers its poll. */
  async function follow(first: PendingPairingResponse, answer: () => Response | Promise<Response> = () => Response.json({})) {
    const sent: { method: string; path: string; body: unknown }[] = []
    const queue = [first]
    let deliver: ((res: Response) => void) | null = null
    fakeFetch(({ url, init }) => {
      if (url.pathname.endsWith("/pending") && (init.method ?? "GET") === "GET") {
        const next = queue.shift()
        return next ? Response.json(next) : new Promise<Response>((resolve) => (deliver = resolve))
      }
      sent.push({ method: init.method!, path: url.pathname, body: init.body && JSON.parse(String(init.body)) })
      return answer()
    })
    // The card asks for relative paths, which only a browser can resolve.
    const stubbed = fetch
    vi.stubGlobal("fetch", (path: string, init?: RequestInit) => stubbed(`http://localhost:3847${path}`, init))
    const card = createApproveCard()
    void card.follow(abort.signal)
    await vi.advanceTimersByTimeAsync(0)
    return {
      card,
      sent,
      async push(next: PendingPairingResponse) {
        deliver!(Response.json(next))
        await vi.advanceTimersByTimeAsync(0)
      },
    }
  }

  it("approves the request it shows", async () => {
    const { card, sent } = await follow(pending())
    await card.approve()
    expect(sent).toEqual([{ method: "POST", path: "/api/pairing/approve", body: { version: "a-1" } }])
    expect(card.store.get()).toEqual({ step: "approved" })
  })

  it.each([
    [410, { step: "expired" }],
    [500, { ...request, failed: true }],
  ])("shows a %s answer to approve", async (status, expected) => {
    const { card } = await follow(pending(), () => Response.json({}, { status }))
    await card.approve()
    expect(card.store.get()).toEqual(expected)
  })

  it("declines, then closes its window", async () => {
    const { card, sent } = await follow(pending())
    await card.decline()
    expect(sent).toEqual([{ method: "DELETE", path: "/api/pairing/pending", body: undefined }])
    expect(card.store.get()).toEqual({ step: "idle" })
    expect(close).toHaveBeenCalledOnce()
  })

  it("closes even when the poll reports the cancellation first", async () => {
    let answer: (res: Response) => void = () => {}
    const { card, push } = await follow(pending(), () => new Promise((resolve) => (answer = resolve)))
    const declined = card.decline()
    await push(ended("cancelled"))
    answer(Response.json({}))
    await declined
    expect(close).toHaveBeenCalledOnce()
  })

  it("stays open when declining fails", async () => {
    const { card } = await follow(pending(), () => Response.json({}, { status: 500 }))
    await card.decline()
    expect(card.store.get()).toEqual({ ...request, failed: true })
    expect(close).not.toHaveBeenCalled()
  })

  it.each(["approve", "decline"] as const)("sends one %s and drops its answer once a newer request shows", async (action) => {
    let answer: (res: Response) => void = () => {}
    const { card, sent, push } = await follow(pending(), () => new Promise((resolve) => (answer = resolve)))
    const first = card[action]()
    void card[action]()
    await push(pending("a-3", "DEF567"))
    answer(Response.json({}))
    await first
    expect(sent).toHaveLength(1)
    expect(card.store.get()).toEqual({ ...request, version: "a-3", match: "DEF567" })
    expect(close).not.toHaveBeenCalled()
  })

  it("closes a window that just paired, and goes to the site if the browser refuses", async () => {
    const { card, push } = await follow(pending())
    await push(ended("paired", 1))
    expect(card.store.get()).toEqual({ step: "leaving" })
    expect(close).toHaveBeenCalledOnce()
    expect(replace).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(300)
    expect(replace).toHaveBeenCalledWith(SITE)
  })

  it("only navigates when already paired on load", async () => {
    await follow(ended("idle", 1))
    await vi.advanceTimersByTimeAsync(300)
    expect(replace).toHaveBeenCalledExactlyOnceWith(SITE)
    expect(close).not.toHaveBeenCalled()
  })
})

it("renders on the server before it knows anything", () => {
  expect(renderToStaticMarkup(createElement(ConnectScreen))).not.toContain("ns-panel")
})

describe("ConnectView", () => {
  const markup = (card: Card) =>
    renderToStaticMarkup(createElement(ConnectView, { card, onApprove: () => {}, onDecline: () => {} }))
  const text = (html: string) => html.replace(/<[^>]+>/g, "")

  it("shows nothing while looking", () => {
    expect(markup({ step: "looking" })).not.toContain("ns-panel")
  })

  it("leaves the theme toggle off the approve card", () => {
    expect(markup(request)).not.toContain("ns-theme-toggle")
    expect(markup({ step: "looking" })).not.toContain("ns-theme-toggle")
  })

  it.each<[string, Card, string]>([
    ["idle", { step: "idle" }, "open nightscreen.wherekevin.is to connect"],
    ["approved", { step: "approved" }, "approved, finishing on nightscreen.wherekevin.is"],
    ["expired", { step: "expired" }, "That request expired. Try again from nightscreen.wherekevin.is"],
    ["leaving", { step: "leaving" }, "Opening nightscreen.wherekevin.is"],
  ])("%s links to the site", (_name, card, expected) => {
    const html = markup(card)
    expect(text(html)).toContain(expected)
    expect(html).toContain(`href="${SITE}"`)
  })

  it("asks to compare the code, without showing the secret one", () => {
    const shown = text(markup(request))
    expect(shown).toContain("nightscreen.wherekevin.is wants to connect")
    expect(shown).toContain("ABC234")
    expect(shown).toContain("Check that the site shows the same code.")
    expect(shown).toContain("approve")
    expect(shown).toContain("not me")
    expect(shown).not.toContain("That didn")
  })

  it("says when a click failed", () => {
    expect(text(markup({ ...request, failed: true }))).toContain("That didn&#x27;t work. Try again.")
  })
})
