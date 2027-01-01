/** @vitest-environment jsdom */

import { act, createElement, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Dashboard } from "@/components/dashboard"
import { Remote } from "@/components/remote"
import { SessionContext } from "@/components/session"
import { DEFAULT_STORE, type AppStore } from "@/lib/types"
import { ownDevice } from "@/lib/watch/state"

const apiFetch = vi.fn()
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  apiFetch: (...args: unknown[]) => apiFetch(...args),
}))

let root: Root
let host: HTMLDivElement
let posts: { url: string; body: unknown }[]

const holder = { target: "browser", device: "iphone", launchId: "a" }

function store(running: boolean, playback: object = holder): AppStore {
  return {
    ...DEFAULT_STORE,
    shows: [
      {
        id: "s",
        imdbId: "tt1",
        name: "Vinland Saga",
        runtimeMinutes: 24,
        enabled: true,
        weight: 1,
        episodeCount: 12,
        addedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    runtime: {
      ...DEFAULT_STORE.runtime,
      running,
      notice: running ? "Watching on iphone" : undefined,
      nowPlaying: running
        ? {
            showId: "s",
            showName: "Vinland Saga",
            imdbId: "tt1",
            episodeId: "tt1:2:3",
            season: 2,
            episode: 3,
            episodeName: "Snake",
            label: "S2E3",
            deepLink: "x",
            startedAt: "2026-01-01T00:00:00.000Z",
            advanceAt: "2026-01-01T00:24:00.000Z",
            launchId: "a",
            playerStarted: true,
          }
        : null,
    },
    playback,
  } as AppStore
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  sessionStorage.clear()
  posts = []
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  apiFetch.mockReset()
  window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function serve(running: boolean, playback: object = holder) {
  apiFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") posts.push({ url, body: JSON.parse(String(init.body)) })
    if (url.startsWith("/api/health")) return Response.json({ checkedAt: "2026-01-01", ok: true, checks: [] })
    if (url === "/api/playback") return Response.json((playback = { target: "mpv" }))
    if (url.startsWith("/api/lineup")) return Response.json({ channelId: null, revision: 1, entries: [], reserve: [] })
    if (url === "/api/player") return Response.json({ playback: null })
    return Response.json({ ...store(running), playback })
  })
}

async function render(element: ReactNode) {
  await act(async () => {
    root.render(element)
  })
}

const button = (text: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) as HTMLButtonElement
const watchLinks = (within = "") => [...host.querySelectorAll(`${within} a[href="/watch"]`)]

async function click(element: HTMLElement) {
  await act(async () => {
    element.click()
  })
}

const pages = [
  ["dashboard", (initial: AppStore) => createElement(Dashboard, { initial, lockTabs: false })],
  ["remote", (initial: AppStore) => createElement(Remote, { initial })],
] as const

describe.each(pages)("%s", (_name, page) => {
  it("says who is watching, offers taking it back instead of Watch here", async () => {
    serve(true)
    await render(page(store(true)))
    expect(host.textContent).toContain("Watching on iPhone")
    expect(host.textContent).not.toContain("Watching on iphone")
    expect(watchLinks("main")).toEqual([])
    await click(button("Take it back"))
    expect(posts).toEqual([{ url: "/api/playback", body: { target: "mpv" } }])
    expect(watchLinks("main").length).toBeGreaterThan(0)
  })

  it("gives an abandoned browser's playback back to Peak before starting", async () => {
    serve(false)
    await render(page(store(false)))
    await click(button("Start TV mode"))
    expect(posts).toEqual([
      { url: "/api/playback", body: { target: "mpv" } },
      { url: "/api/tv", body: { action: "start" } },
    ])
  })

  it("shows nothing of it on the hosted site", async () => {
    serve(true)
    const session = { paused: false, epoch: 0, address: "site", banner: null }
    await render(createElement(SessionContext.Provider, { value: session }, page(store(true))))
    expect(watchLinks()).toEqual([])
    expect(host.textContent).not.toContain("Watching on iPhone")
  })
})

describe("Watch here around the lineup", () => {
  const here = { ...holder, device: ownDevice(navigator.userAgent, navigator.maxTouchPoints) }

  async function open(playback: object, running = true) {
    window.history.replaceState(null, "", "/local")
    serve(running, playback)
    await render(createElement(Dashboard, { initial: store(running, playback), lockTabs: false }))
  }

  afterEach(() => window.history.replaceState(null, "", "/"))

  it("stays in the lineup and the sidebar while Peak is playing", async () => {
    await open({ target: "mpv" })
    expect(watchLinks(".ns-side")).toHaveLength(1)
    await click(button("Lineup"))
    expect(watchLinks(".ns-lineup")).toHaveLength(1)
    expect(watchLinks(".ns-side")).toHaveLength(1)
  })

  it("stays in the sidebar while another device is watching", async () => {
    await open(holder)
    expect(watchLinks(".ns-side")).toHaveLength(1)
    await click(button("Lineup"))
    expect(watchLinks(".ns-side")).toHaveLength(1)
  })

  it("is nowhere while this browser is watching", async () => {
    await open(here)
    expect(watchLinks()).toEqual([])
    await click(button("Lineup"))
    expect(watchLinks()).toEqual([])
  })

  it("leaves the lineup to Start TV mode when nothing is on, and stays in the sidebar", async () => {
    await open({ target: "mpv" }, false)
    await click(button("Lineup"))
    expect(watchLinks(".ns-lineup")).toEqual([])
    expect(watchLinks(".ns-side")).toHaveLength(1)
  })
})
