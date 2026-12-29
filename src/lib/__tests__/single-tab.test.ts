/** @vitest-environment jsdom */

import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Dashboard } from "@/components/dashboard"
import { openSingleTab, type SingleTabRole, type SingleTabSession } from "@/lib/single-tab"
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
  let role: SingleTabRole = "owner"
  const session = openSingleTab({
    storage,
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

  it("claims ownership as soon as the tab starts", () => {
    const first = start()
    expect(first.role).toBe("owner")
  })

  it("lets a new tab take over and moves the old owner", async () => {
    const owner = start()
    const next = start()
    expect(next.role).toBe("owner")
    await wait(20)
    expect(owner.role).toBe("moved")
    expect(next.role).toBe("owner")
  })

  it("lets the moved tab take ownership back", async () => {
    const owner = start()
    const next = start()
    await wait(20)
    expect(owner.role).toBe("moved")

    owner.session.takeOver()
    await wait(20)
    expect(owner.role).toBe("owner")
    expect(next.role).toBe("moved")
  })

  it("does not promote a moved tab when the owner closes", async () => {
    const owner = start()
    const next = start()
    await wait(20)
    expect(owner.role).toBe("moved")

    next.session.stop()
    open.splice(open.indexOf(next.session), 1)
    await wait(20)
    expect(owner.role).toBe("moved")
  })

  it("lets a moved tab take over on resume when the owner is gone", async () => {
    const first = tab(memoryStorage(), undefined)
    first.session.start()
    open.push(first.session)
    const next = start()
    await wait(20)
    expect(first.role).toBe("moved")

    next.session.stop()
    open.splice(open.indexOf(next.session), 1)
    first.session.resume()
    await wait(40)
    expect(first.role).toBe("moved")
    await wait(320)
    expect(first.role).toBe("owner")
  })

  it("does not steal from a live owner when a moved tab resumes", async () => {
    const first = start()
    const next = start()
    await wait(20)
    expect(first.role).toBe("moved")

    first.session.resume()
    await wait(360)
    expect(first.role).toBe("moved")
    expect(next.role).toBe("owner")
  })

  it("keeps ownership across a reload", async () => {
    const storage = memoryStorage()
    const first = start(storage)
    expect(first.role).toBe("owner")

    first.session.stop()
    open.splice(open.indexOf(first.session), 1)

    const reloaded = start(storage)
    expect(reloaded.role).toBe("owner")
    await wait(20)
    expect(reloaded.role).toBe("owner")
  })

  it("lets a duplicated tab take over and mints it a fresh id", async () => {
    const storage = memoryStorage()
    const owner = start(storage)
    const originalId = storage.getItem("nightscreen.tab-id")

    const copied = memoryStorage()
    copied.setItem("nightscreen.tab-id", originalId!)
    copied.setItem("nightscreen.tab-owner", storage.getItem("nightscreen.tab-owner")!)
    const duplicate = start(copied)
    expect(duplicate.role).toBe("owner")
    await wait(20)
    expect(duplicate.role).toBe("owner")
    expect(owner.role).toBe("moved")
    expect(copied.getItem("nightscreen.tab-id")).not.toBe(originalId)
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
    return { host, root }
  }

  it("loads the dashboard immediately when this tab is alone", async () => {
    const { host } = await mount()
    expect(host.querySelector(".ns-shell")).not.toBeNull()
    expect(host.textContent).toContain("The shelf")
    expect(host.textContent).not.toContain("moved to another tab")
    expect(host.textContent).not.toContain("nightscreen is open in another tab.")
  })

  it("lands a new tab on the dashboard and moves the old owner", async () => {
    const owner = await mount()
    expect(owner.host.querySelector(".ns-shell")).not.toBeNull()

    const next = await mount()
    expect(next.host.querySelector(".ns-shell")).not.toBeNull()
    expect(next.host.textContent).not.toContain("moved to another tab")
    expect(next.host.textContent).not.toContain("nightscreen is open in another tab.")
    expect(next.host.textContent).not.toContain("use this tab")

    await act(async () => {
      await wait(20)
    })
    expect(owner.host.textContent).toContain("moved to another tab")
    expect(owner.host.textContent).toContain("only one tab can run it at a time.")
    expect(owner.host.querySelector(".ns-shell")).toBeNull()
    expect(next.host.querySelector(".ns-shell")).not.toBeNull()
  })

  it("stops polling and player calls on the tab that was moved away", async () => {
    const owner = await mount()
    await act(async () => {
      await wait(50)
    })
    expect(apiFetch.mock.calls.some((call) => String(call[0]).includes("/api/player"))).toBe(true)

    const next = await mount()
    await act(async () => {
      await wait(20)
    })
    expect(owner.host.textContent).toContain("moved to another tab")
    expect(owner.host.querySelector(".ns-shell")).toBeNull()
    const movedButton = [...owner.host.querySelectorAll("button")].find((el) => el.textContent === "use this tab")
    expect(movedButton).toBeTruthy()

    // The new owner keeps polling; unmount it so leftover calls can only come from the moved tab.
    await act(async () => {
      next.root.unmount()
    })
    roots = roots.filter((root) => root !== next.root)
    apiFetch.mockClear()
    await act(async () => {
      await wait(4500)
    })
    const leftover = apiFetch.mock.calls.map((call) => String(call[0]))
    expect(leftover.filter((url) => url.includes("/api/status") || url.includes("/api/player"))).toEqual([])
  })

  it("lets the moved tab take over and load the dashboard", async () => {
    const owner = await mount()
    const next = await mount()
    await act(async () => {
      await wait(20)
    })
    const button = [...owner.host.querySelectorAll("button")].find((el) => el.textContent === "use this tab")
    expect(button).toBeTruthy()
    await act(async () => {
      button!.click()
    })
    await act(async () => {
      await wait(20)
    })
    expect(owner.host.querySelector(".ns-shell")).not.toBeNull()
    expect(next.host.textContent).toContain("moved to another tab")
  })

  it("loads when BroadcastChannel is missing", async () => {
    const original = globalThis.BroadcastChannel
    // @ts-expect-error -- simulating a browser without BroadcastChannel
    delete globalThis.BroadcastChannel
    try {
      const { host } = await mount()
      expect(host.querySelector(".ns-shell")).not.toBeNull()
    } finally {
      globalThis.BroadcastChannel = original
    }
  })
})
