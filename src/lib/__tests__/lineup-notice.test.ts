/** @vitest-environment jsdom */

import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Dashboard } from "@/components/dashboard"
import { SessionContext, type Session } from "@/components/session"
import { statusHasLineup } from "@/lib/lineup-ready"
import { DEFAULT_STORE, type AppStore } from "@/lib/types"

const apiFetch = vi.fn()
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  apiFetch: (...args: unknown[]) => apiFetch(...args),
}))

let root: Root
let host: HTMLDivElement

const session: Session = {
  paused: false,
  epoch: 0,
  address: "nightscreen.wherekevin.is",
  banner: null,
  updateNightscreen: async () => ({ state: "ok", log: "" }),
}

function store(lineup: boolean): AppStore {
  const next = {
    ...DEFAULT_STORE,
    shows: [
      {
        id: "show-1",
        imdbId: "tt1",
        name: "Sample Show",
        runtimeMinutes: 24,
        enabled: true,
        weight: 1,
        episodeCount: 12,
        addedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
  }
  if (!lineup) {
    const policy = { ...next.policy }
    delete (policy as { lineupHours?: unknown }).lineupHours
    next.policy = policy
  }
  return next
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  sessionStorage.clear()
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  apiFetch.mockReset()
  apiFetch.mockImplementation(async (input: unknown) => {
    const url = String(input)
    if (url.includes("/api/health")) {
      return Response.json({ checkedAt: "2026-01-01T00:00:00.000Z", ok: true, checks: [] })
    }
    if (url.startsWith("/api/lineup") || url.startsWith("/api/upcoming")) {
      return Response.json({ error: "not found" }, { status: 404 })
    }
    return Response.json(store(true))
  })
  if (!window.matchMedia) {
    window.matchMedia = (query: string) =>
      ({
        matches: false,
        media: query,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
        dispatchEvent() {
          return false
        },
        onchange: null,
      }) as MediaQueryList
  }
  if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as typeof ResizeObserver
  }
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  session.updateNightscreen = async () => ({ state: "ok", log: "" })
})

async function render(initial: AppStore, hosted: boolean) {
  await act(async () => {
    const dashboard = createElement(Dashboard, { initial })
    root.render(hosted ? createElement(SessionContext, { value: session }, dashboard) : dashboard)
  })
}

describe("hosted lineup notice", () => {
  it("asks to update when the local copy has no lineup capability", async () => {
    await render(store(false), true)
    await act(async () => {
      await Promise.resolve()
    })
    expect(host.textContent).toContain("Update Nightscreen to use lineup")
    expect(host.textContent).toContain("This copy of Nightscreen is too old for the lineup")
    expect([...host.querySelectorAll("button")].some((button) => button.textContent === "Update Nightscreen")).toBe(true)
  })

  it("stays quiet on a current install", async () => {
    apiFetch.mockImplementation(async (input: unknown) => {
      const url = String(input)
      if (url.includes("/api/health")) {
        return Response.json({ checkedAt: "2026-01-01T00:00:00.000Z", ok: true, checks: [] })
      }
      if (url.startsWith("/api/lineup")) {
        return Response.json({ channelId: null, entries: [], reserve: [], updatedAt: "", revision: 0 })
      }
      return Response.json(store(true))
    })
    await render(store(true), true)
    await act(async () => {
      await Promise.resolve()
    })
    expect(host.textContent).not.toContain("too old for the lineup")
  })

  it("does not show the hosted notice on the local dashboard", async () => {
    await render(store(false), false)
    expect(host.textContent).not.toContain("too old for the lineup")
  })

  it("does not treat a failed status poll as a stale copy", async () => {
    apiFetch.mockImplementation(async (input: unknown) => {
      const url = String(input)
      if (url.includes("/api/health")) {
        return Response.json({ checkedAt: "2026-01-01T00:00:00.000Z", ok: true, checks: [] })
      }
      if (url.startsWith("/api/status")) throw new Error("network")
      return Response.json(store(true))
    })
    await render(store(true), true)
    await act(async () => {
      await Promise.resolve()
    })
    expect(host.textContent).not.toContain("too old for the lineup")
  })

  it("shows one notice inside the lineup view", async () => {
    await render(store(false), true)
    const lineup = [...host.querySelectorAll("button")].find((button) => button.textContent?.includes("Lineup"))
    expect(lineup).toBeTruthy()
    await act(async () => {
      lineup!.click()
    })
    expect(host.textContent?.split("too old for the lineup").length).toBe(2)
    expect(host.textContent).toContain("Update Nightscreen to load this lineup.")
    expect(host.textContent).not.toContain("Couldn't load upcoming dates")
    expect(host.textContent).not.toContain("Your lineup still plays as planned")
    expect(apiFetch.mock.calls.some((call) => String(call[0]).startsWith("/api/upcoming"))).toBe(false)
  })

  it("keeps the success state after the lineup becomes available", async () => {
    let current = store(false)
    apiFetch.mockImplementation(async (input: unknown) => {
      const url = String(input)
      if (url.includes("/api/health")) {
        return Response.json({ checkedAt: "2026-01-01T00:00:00.000Z", ok: true, checks: [] })
      }
      if (url.startsWith("/api/lineup")) {
        return Response.json({ channelId: null, entries: [], reserve: [], updatedAt: "", revision: 0 })
      }
      if (url.startsWith("/api/upcoming")) {
        return Response.json({ events: [], refreshedAt: null, stale: false })
      }
      return Response.json(current)
    })
    session.updateNightscreen = async () => {
      current = store(true)
      return { state: "ok", log: "build ok" }
    }
    await render(store(false), true)
    const update = [...host.querySelectorAll("button")].find((button) => button.textContent === "Update Nightscreen")
    expect(update).toBeTruthy()
    await act(async () => {
      update!.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(host.textContent).toContain("The update finished. Nightscreen is running again.")
    expect(host.textContent).not.toContain("too old for the lineup")
  })

  it("loads upcoming as soon as the updated copy is back", async () => {
    let current = store(false)
    apiFetch.mockImplementation(async (input: unknown) => {
      const url = String(input)
      if (url.includes("/api/health")) {
        return Response.json({ checkedAt: "2026-01-01T00:00:00.000Z", ok: true, checks: [] })
      }
      if (url.startsWith("/api/lineup")) {
        if (!statusHasLineup(current)) return Response.json({ error: "not found" }, { status: 404 })
        return Response.json({ channelId: null, entries: [], reserve: [], updatedAt: "", revision: 0 })
      }
      if (url.startsWith("/api/upcoming")) {
        if (!statusHasLineup(current)) return Response.json({ error: "not found" }, { status: 404 })
        return Response.json({ events: [], refreshedAt: null, stale: false })
      }
      return Response.json(current)
    })
    session.updateNightscreen = async () => {
      current = store(true)
      return { state: "ok", log: "build ok" }
    }
    await render(store(false), true)
    const lineup = [...host.querySelectorAll("button")].find((button) => button.textContent?.includes("Lineup"))
    await act(async () => {
      lineup!.click()
    })
    expect(host.textContent).not.toContain("Couldn't load upcoming dates")
    const update = [...host.querySelectorAll("button")].find((button) => button.textContent === "Update Nightscreen")
    await act(async () => {
      update!.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30))
    })
    expect(apiFetch.mock.calls.some((call) => String(call[0]).startsWith("/api/upcoming"))).toBe(true)
    expect(host.textContent).toContain("No new seasons announced for your shelf yet.")
    expect(host.textContent).not.toContain("Couldn't load upcoming dates")
  })
})
