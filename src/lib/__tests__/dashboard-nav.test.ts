/** @vitest-environment jsdom */

import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Dashboard } from "@/components/dashboard"
import { DEFAULT_STORE, type AppStore } from "@/lib/types"

const apiFetch = vi.fn()
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  apiFetch: (...args: unknown[]) => apiFetch(...args),
}))

let root: Root
let host: HTMLDivElement

function sampleStore(activeChannelId: string | null = null): AppStore {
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
    channels: [
      { id: "ch-comfy", name: "Comfy", showIds: ["tt1"] },
      { id: "ch-action", name: "Action", showIds: ["tt1"] },
    ],
    runtime: { ...DEFAULT_STORE.runtime, activeChannelId },
  }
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
    if (url.includes("/api/tv")) return Response.json(sampleStore("ch-comfy"))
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

async function render(store = sampleStore()) {
  await act(async () => {
    root.render(createElement(Dashboard, { initial: store }))
  })
  const until = Date.now() + 800
  while (Date.now() < until && !host.querySelector(".ns-shell")) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30))
    })
  }
}

function trigger() {
  return host.querySelector(".ns-side-trigger") as HTMLButtonElement
}

function aside() {
  return host.querySelector("aside.ns-side") as HTMLElement
}

async function openNav() {
  await act(async () => {
    trigger().click()
  })
}

describe("dashboard channel drawer", () => {
  it("opens from the channel trigger and closes on Esc, returning focus", async () => {
    await render()
    expect(trigger().getAttribute("aria-expanded")).toBe("false")
    expect(trigger().getAttribute("aria-haspopup")).toBe("dialog")
    expect(trigger().getAttribute("aria-label")).toBe("Channels, Everything")
    expect(trigger().querySelector(".ns-side-chevron")).not.toBeNull()
    expect(trigger().querySelector(".ns-side-chevron-open")).toBeNull()
    expect(host.querySelector("#ns-side-panel")?.getAttribute("role")).toBeNull()
    expect(aside().classList.contains("ns-side-open")).toBe(false)

    await openNav()
    expect(trigger().getAttribute("aria-expanded")).toBe("true")
    expect(trigger().querySelector(".ns-side-chevron-open")).not.toBeNull()
    expect(aside().classList.contains("ns-side-open")).toBe(true)
    const panel = host.querySelector("#ns-side-panel")
    expect(panel?.getAttribute("role")).toBe("dialog")
    expect(panel?.getAttribute("aria-modal")).toBe("true")
    expect(panel?.getAttribute("aria-label")).toBe("Channels")
    expect(host.querySelector(".ns-side-backdrop")).not.toBeNull()

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    })
    expect(trigger().getAttribute("aria-expanded")).toBe("false")
    expect(aside().classList.contains("ns-side-open")).toBe(false)
    expect(trigger().querySelector(".ns-side-chevron-open")).toBeNull()
    expect(host.querySelector("#ns-side-panel")?.getAttribute("role")).toBeNull()
    expect(document.activeElement).toBe(trigger())
  })

  it("closes when the backdrop is tapped", async () => {
    await render()
    await openNav()
    const backdrop = host.querySelector(".ns-side-backdrop") as HTMLButtonElement
    await act(async () => {
      backdrop.click()
    })
    expect(aside().classList.contains("ns-side-open")).toBe(false)
    expect(document.activeElement).toBe(trigger())
  })

  it("switches channel and closes the drawer", async () => {
    await render()
    await openNav()
    const comfy = [...host.querySelectorAll('[role="radio"]')].find((el) => el.textContent?.includes("Comfy"))
    await act(async () => {
      ;(comfy as HTMLElement).click()
    })
    expect(apiFetch).toHaveBeenCalledWith(
      "/api/tv",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ action: "channel", channelId: "ch-comfy", now: false }),
      }),
    )
    expect(aside().classList.contains("ns-side-open")).toBe(false)
    expect(trigger().textContent).toContain("Comfy")
  })

  it("keeps the drawer open when the active channel name is clicked to rename", async () => {
    await render(sampleStore("ch-comfy"))
    await openNav()
    const rename = host.querySelector('button[aria-label="Rename Comfy"]') as HTMLButtonElement
    await act(async () => {
      rename.click()
    })
    expect(aside().classList.contains("ns-side-open")).toBe(true)
    expect(host.querySelector("input.ns-channel-name-input")).not.toBeNull()
  })

  it("still renders the desktop sidebar: mark, channels, remote, settings, theme", async () => {
    await render()
    const side = aside()
    expect(side.querySelector(".ns-wordmark")?.textContent).toBe("Nightscreen")
    expect(side.querySelector('[role="radiogroup"]')).not.toBeNull()
    expect(side.textContent).toContain("New channel")
    expect(side.textContent).toContain("Phone remote")
    expect(side.textContent).toContain("Settings")
    expect(side.querySelector(".ns-theme-toggle")).not.toBeNull()
    expect(host.querySelector("main #shelf-heading")?.textContent).toBe("The shelf")
    expect(host.querySelector(".ns-shell > aside.ns-side")).not.toBeNull()
    expect(host.querySelector(".ns-shell > main")).not.toBeNull()
  })
})
