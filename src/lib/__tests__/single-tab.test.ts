/** @vitest-environment jsdom */

import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Dashboard } from "@/components/dashboard"
import { openSingleTab, SINGLE_TAB_WAIT_MS, type SingleTabRole, type SingleTabSession } from "@/lib/single-tab"
import { DEFAULT_STORE, type AppStore } from "@/lib/types"

const apiFetch = vi.fn()
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  apiFetch: (...args: unknown[]) => apiFetch(...args),
}))

function memoryStorage() {
  const data = new Map<string, string>()
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value)
    },
    removeItem: (key: string) => {
      data.delete(key)
    },
  }
}

function tab(storage = memoryStorage(), BroadcastChannelImpl?: typeof BroadcastChannel | null) {
  let role: SingleTabRole = "checking"
  const session = openSingleTab({
    storage,
    waitMs: 40,
    BroadcastChannelImpl,
    onRole: (next) => {
      role = next
    },
  })
  return {
    storage,
    session,
    get role() {
      return role
    },
  }
}

async function wait(ms: number) {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

describe("single-tab ownership", () => {
  const open: SingleTabSession[] = []

  afterEach(() => {
    for (const session of open) session.stop()
    open.length = 0
  })

  function start(storage = memoryStorage(), BroadcastChannelImpl?: typeof BroadcastChannel | null) {
    const next = tab(storage, BroadcastChannelImpl)
    next.session.start()
    open.push(next.session)
    return next
  }

  it("loads when no owner answers", async () => {
    const first = start()
    await wait(60)
    expect(first.role).toBe("owner")
  })

  it("shows the notice when an owner answers", async () => {
    const owner = start()
    await wait(60)
    expect(owner.role).toBe("owner")

    const next = start()
    await wait(60)
    expect(next.role).toBe("blocked")
    expect(owner.role).toBe("owner")
  })

  it("lets a waiting tab take over and moves the old owner", async () => {
    const owner = start()
    await wait(60)
    const next = start()
    await wait(60)
    expect(next.role).toBe("blocked")

    next.session.takeOver()
    await wait(20)
    expect(next.role).toBe("owner")
    expect(owner.role).toBe("moved")
  })

  it("does not promote a waiting tab when the owner closes", async () => {
    const owner = start()
    await wait(60)
    const next = start()
    await wait(60)
    expect(next.role).toBe("blocked")

    owner.session.stop()
    open.splice(open.indexOf(owner.session), 1)
    await wait(60)
    expect(next.role).toBe("blocked")
  })

  it("keeps ownership across a reload", async () => {
    const storage = memoryStorage()
    const first = start(storage)
    await wait(60)
    expect(first.role).toBe("owner")

    first.session.stop()
    open.splice(open.indexOf(first.session), 1)

    const reloaded = start(storage)
    await wait(60)
    expect(reloaded.role).toBe("owner")
  })

  it("treats a duplicated tab with copied storage as a new tab", async () => {
    const storage = memoryStorage()
    const owner = start(storage)
    await wait(60)
    expect(owner.role).toBe("owner")

    const copied = memoryStorage()
    copied.setItem("nightscreen.tab-id", storage.getItem("nightscreen.tab-id")!)
    copied.setItem("nightscreen.tab-owner", storage.getItem("nightscreen.tab-owner")!)
    const duplicate = start(copied)
    await wait(60)
    expect(duplicate.role).toBe("blocked")
    expect(owner.role).toBe("owner")
    expect(copied.getItem("nightscreen.tab-id")).not.toBe(storage.getItem("nightscreen.tab-id"))
  })

  it("loads when BroadcastChannel is missing", () => {
    const first = start(memoryStorage(), null)
    expect(first.role).toBe("solo")
  })
})

function onAirStore(): AppStore {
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
    runtime: {
      ...DEFAULT_STORE.runtime,
      running: true,
      nowPlaying: {
        showId: "show-1",
        showName: "Sample Show",
        imdbId: "tt1",
        episodeId: "ep-1",
        season: 1,
        episode: 1,
        episodeName: "Pilot",
        label: "S1E1",
        deepLink: "mock://ep-1",
        startedAt: "2026-01-01T00:00:00.000Z",
        advanceAt: "2026-01-01T00:24:00.000Z",
      },
    },
    policy: { ...DEFAULT_STORE.policy, mockLaunch: false },
  }
}

describe("dashboard single-tab gate", () => {
  let roots: Root[] = []
  let hosts: HTMLDivElement[] = []

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    sessionStorage.clear()
    apiFetch.mockReset()
    apiFetch.mockImplementation(async (input: unknown) => {
      const url = String(input)
      if (url.includes("/api/player")) return Response.json({ playback: { paused: false, position: 12, duration: 100 } })
      if (url.includes("/api/health")) {
        return Response.json({ checkedAt: "2026-01-01T00:00:00.000Z", ok: true, checks: [] })
      }
      return Response.json(onAirStore())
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
    for (const root of roots) act(() => root.unmount())
    for (const host of hosts) host.remove()
    roots = []
    hosts = []
    sessionStorage.clear()
  })

  async function mount(store = onAirStore()) {
    const host = document.createElement("div")
    document.body.append(host)
    const root = createRoot(host)
    hosts.push(host)
    roots.push(root)
    await act(async () => {
      root.render(createElement(Dashboard, { initial: store }))
    })
    return host
  }

  async function waitForDashboard(host: HTMLElement) {
    const until = Date.now() + SINGLE_TAB_WAIT_MS + 400
    while (Date.now() < until) {
      if (host.querySelector(".ns-shell")) return
      await act(async () => {
        await wait(30)
      })
    }
    throw new Error("dashboard did not load")
  }

  it("loads the dashboard when this tab is alone", async () => {
    const host = await mount()
    await waitForDashboard(host)
    expect(host.textContent).toContain("The shelf")
    expect(host.textContent).not.toContain("nightscreen is open in another tab.")
  })

  it("shows the notice when another tab already owns the origin", async () => {
    const owner = new BroadcastChannel("nightscreen")
    owner.addEventListener("message", (event: MessageEvent<{ type?: string; from?: string }>) => {
      if (event.data?.type === "ping") owner.postMessage({ type: "here", from: "owner-tab" })
    })
    try {
      const next = await mount()
      await act(async () => {
        await wait(SINGLE_TAB_WAIT_MS + 80)
      })
      expect(next.textContent).toContain("nightscreen is open in another tab.")
      expect(next.textContent).toContain("only one tab can run it at a time.")
      expect(next.querySelector(".ns-shell")).toBeNull()
    } finally {
      owner.close()
    }
  })

  it("stops polling and player calls on the tab that was moved away", async () => {
    const owner = await mount()
    await waitForDashboard(owner)
    await act(async () => {
      await wait(50)
    })
    expect(apiFetch.mock.calls.some((call) => String(call[0]).includes("/api/player"))).toBe(true)

    const other = new BroadcastChannel("nightscreen")
    await act(async () => {
      other.postMessage({ type: "claim", from: "other-tab", takeover: true, at: Date.now() })
      await wait(40)
    })

    expect(owner.textContent).toContain("moved to another tab")
    expect(owner.querySelector(".ns-shell")).toBeNull()
    const movedButton = [...owner.querySelectorAll("button")].find((el) => el.textContent === "use this tab")
    expect(movedButton).toBeTruthy()

    apiFetch.mockClear()
    await act(async () => {
      await wait(4500)
    })
    const leftover = apiFetch.mock.calls.map((call) => String(call[0]))
    expect(leftover.filter((url) => url.includes("/api/status") || url.includes("/api/player"))).toEqual([])
    other.close()
  })

  it("lets the notice take over and load the dashboard", async () => {
    const peer = new BroadcastChannel("nightscreen")
    peer.addEventListener("message", (event: MessageEvent<{ type?: string }>) => {
      if (event.data?.type === "ping") peer.postMessage({ type: "here", from: "owner-tab" })
    })
    try {
      const next = await mount()
      await act(async () => {
        await wait(SINGLE_TAB_WAIT_MS + 80)
      })
      const button = [...next.querySelectorAll("button")].find((el) => el.textContent === "use this tab")
      expect(button).toBeTruthy()
      await act(async () => {
        button!.click()
      })
      await waitForDashboard(next)
      expect(next.querySelector(".ns-shell")).not.toBeNull()
    } finally {
      peer.close()
    }
  })

  it("loads when BroadcastChannel is missing", async () => {
    const original = globalThis.BroadcastChannel
    // @ts-expect-error -- simulating a browser without BroadcastChannel
    delete globalThis.BroadcastChannel
    try {
      const host = await mount()
      await act(async () => {
        await wait(20)
      })
      expect(host.querySelector(".ns-shell")).not.toBeNull()
    } finally {
      globalThis.BroadcastChannel = original
    }
  })
})
