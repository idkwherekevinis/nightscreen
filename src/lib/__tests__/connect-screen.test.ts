import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { ConnectView, shouldOpenSite } from "@/components/connect-screen"
import type { PendingPairingResponse } from "@/lib/local-api-contract"

const pending = (pairedBrowsers = 0, expiresInMs = 90_000): PendingPairingResponse => ({
  version: "a-1",
  state: "pending",
  code: "ABC234",
  expiresAt: new Date(Date.now() + expiresInMs).toISOString(),
  origin: "https://nightscreen.wherekevin.is",
  pairedBrowsers,
})

const ended = (state: "idle" | "paired" | "expired", pairedBrowsers = 0): PendingPairingResponse => ({
  version: "a-2",
  state,
  pairedBrowsers,
})

const markup = (now: PendingPairingResponse | "opening") => renderToStaticMarkup(createElement(ConnectView, { now }))
const text = (html: string) => html.replace(/<[^>]+>/g, "")
const panel = (html: string) => text(/py-6 text-center">(.*?)<\/div>/.exec(html)?.[1] ?? "")
const SITE_LINK = 'href="https://nightscreen.wherekevin.is"'

describe("shouldOpenSite", () => {
  it.each([
    ["first visit", ended("idle"), true, false],
    ["already paired, on load", ended("idle", 1), true, true],
    ["a live code, on load", pending(1), true, false],
    ["just paired", ended("paired", 1), false, true],
    ["paired, then disconnected", ended("paired"), true, false],
    ["a code expiring on an open page", ended("expired", 1), false, false],
  ])("%s", (_name, next, onLoad, open) => {
    expect(shouldOpenSite(next, onLoad)).toBe(open)
  })
})

describe("ConnectView", () => {
  it("shows a pending code and where to enter it", () => {
    const html = markup(pending())
    expect(text(html)).toContain("Enter this code at nightscreen.wherekevin.is")
    expect(text(html)).toContain("ABC234")
    expect(text(html)).toContain("Expires in 1:30")
    expect(html).toContain(SITE_LINK)
  })

  it.each(["idle", "expired"] as const)("points at the site when %s", (state) => {
    const html = markup(ended(state))
    expect(panel(html)).toBe("open nightscreen.wherekevin.is to connect")
    expect(html).toContain(SITE_LINK)
  })

  it("drops a code whose countdown has finished", () => {
    const html = markup(pending(0, -1000))
    expect(panel(html)).toBe("open nightscreen.wherekevin.is to connect")
  })

  it("says it is opening the site", () => {
    const html = markup("opening")
    expect(text(html)).toContain("Opening nightscreen.wherekevin.is")
    expect(html).toContain(SITE_LINK)
  })
})
