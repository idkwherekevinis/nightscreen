/** @vitest-environment jsdom */

import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Dashboard } from "@/components/dashboard"
import { HostedStopNightscreen, StopNightscreen } from "@/components/install-guide"
import { SessionContext, type Session } from "@/components/session"
import { stopCommand, type SetupOs } from "@/lib/setup-contract"
import { DEFAULT_STORE, type AppStore } from "@/lib/types"
import { HOSTED_HOST } from "../screen"

const apiFetch = vi.fn()
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  apiFetch: (...args: unknown[]) => apiFetch(...args),
}))

const hosted: Session = { paused: false, epoch: 0, address: HOSTED_HOST, banner: null }

const platforms: [SetupOs, string][] = [
  ["macos", "MacIntel"],
  ["linux", "Linux x86_64"],
  ["windows", "Win32"],
]

let root: Root
let host: HTMLDivElement

function sampleStore(): AppStore {
  return {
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
}

function setPlatform(platform: string) {
  Object.defineProperty(navigator, "platform", { configurable: true, value: platform })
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
    return Response.json(sampleStore())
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
})

async function render(node: ReturnType<typeof createElement>) {
  await act(async () => {
    root.render(node)
  })
}

async function renderDashboard(node: ReturnType<typeof createElement>) {
  await render(node)
  expect(host.querySelector(".ns-shell")).not.toBeNull()
}

function stopRow() {
  return host.querySelector("code.ns-command")
}

describe("hosted stop row", () => {
  it.each(platforms)("shows the %s stop command under the muted label", async (os, platform) => {
    setPlatform(platform)
    await render(createElement(HostedStopNightscreen))
    const label = host.querySelector(".ns-kicker")
    expect(label?.textContent).toBe("stop nightscreen")
    expect(host.textContent).not.toContain("Stop Nightscreen")
    expect(stopRow()?.textContent).toBe(stopCommand(os))
    expect(stopRow()?.getAttribute("aria-label")).toBe("Stop Nightscreen")
    expect(host.querySelector("button[aria-label='Copy stop command']")).not.toBeNull()
    expect(host.querySelector("button")?.textContent).toBe("Copy")
    expect([...host.querySelectorAll("button")].some((button) => /stop/i.test(button.textContent ?? "") && button.textContent !== "Copy")).toBe(
      false,
    )
  })

  it.each(platforms)("appears on the hosted dashboard after pairing (%s)", async (os, platform) => {
    setPlatform(platform)
    await renderDashboard(
      createElement(SessionContext.Provider, { value: hosted }, createElement(Dashboard, { initial: sampleStore() })),
    )
    expect([...host.querySelectorAll(".ns-kicker")].map((el) => el.textContent)).toContain("stop nightscreen")
    expect(host.textContent).not.toContain("Stop Nightscreen")
    expect([...host.querySelectorAll("code.ns-command")].map((el) => el.textContent)).toContain(stopCommand(os))
    expect(host.querySelector("button[aria-label='Copy stop command']")).not.toBeNull()
  })

  it("keeps the install guide row title", async () => {
    setPlatform("Linux x86_64")
    await render(createElement(StopNightscreen))
    expect(host.textContent).toContain("Stop Nightscreen")
    expect(host.querySelector(".ns-kicker")).toBeNull()
    expect(stopRow()?.textContent).toBe(stopCommand("linux"))
    expect(host.querySelector("button[aria-label='Copy stop command']")).not.toBeNull()
  })

  it("stays off the local dashboard", async () => {
    setPlatform("MacIntel")
    await renderDashboard(createElement(Dashboard, { initial: sampleStore() }))
    expect(host.querySelector(".ns-shell")).not.toBeNull()
    expect(host.textContent).not.toContain("stop nightscreen")
    expect(host.querySelector("button[aria-label='Copy stop command']")).toBeNull()
    expect(host.textContent).not.toContain(stopCommand("macos"))
  })
})
