/** @vitest-environment jsdom */

import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { LineupView } from "@/components/lineup-view"
import { UpcomingPanel, eventKey } from "@/components/upcoming-panel"
import type { UpcomingEvent } from "@/lib/lineup-contract"
import type { Lineup, LineupEntry } from "@/lib/lineup-contract"
import { DEFAULT_STORE, type AppStore } from "@/lib/types"

const apiFetch = vi.fn()
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  apiFetch: (...args: unknown[]) => apiFetch(...args),
}))

let root: Root
let host: HTMLDivElement

function show(id: string, name: string) {
  return {
    id,
    imdbId: id,
    name,
    runtimeMinutes: 24,
    enabled: true,
    weight: 1,
    episodeCount: 24,
    addedAt: "2026-01-01T00:00:00.000Z",
  }
}

function entry(id: string, showId: string, status: LineupEntry["status"] = "queued"): LineupEntry {
  return {
    id,
    showId,
    episodeIds: [`${showId}:1:1`],
    kind: "series",
    season: 1,
    startEpisode: 1,
    endEpisode: 3,
    durationMinutes: 72,
    source: "generated",
    status,
    startsAt: "2026-12-29T19:00:00.000Z",
    endsAt: "2026-12-29T20:12:00.000Z",
    episodeNumbers: [1, 2, 3],
  }
}

const store: AppStore = {
  ...DEFAULT_STORE,
  shows: [show("one", "One Piece"), show("two", "Death Note"), show("three", "Vinland Saga"), show("four", "Erased")],
  channels: [{ id: "late", name: "Late night anime", showIds: ["one", "two", "three", "four"] }],
  runtime: { ...DEFAULT_STORE.runtime, activeChannelId: "late", running: true },
}

let current: Lineup = {
  channelId: "late",
  revision: 1,
  updatedAt: "2026-12-29T19:00:00.000Z",
  entries: [entry("a", "one", "playing"), entry("b", "two"), entry("c", "three")],
  reserve: [],
}

function json(data: unknown, status = 200) {
  return Response.json(data, { status })
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  current = {
    channelId: "late",
    revision: 1,
    updatedAt: "2026-12-29T19:00:00.000Z",
    entries: [entry("a", "one", "playing"), entry("b", "two"), entry("c", "three")],
    reserve: [],
  }
  apiFetch.mockReset()
  apiFetch.mockImplementation(async (input: unknown, init?: RequestInit) => {
    const url = String(input)
    if (url.startsWith("/api/lineup") && (!init || init.method === undefined || init.method === "GET")) return json(current)
    if (url === "/api/lineup" && init?.method === "PUT") {
      const body = JSON.parse(String(init.body))
      if (body.revision !== current.revision) {
        return json({ error: "revision_conflict", current }, 409)
      }
      current = {
        ...current,
        revision: current.revision + 1,
        entries: body.entries
          .filter((row: { id?: string }) => row.id)
          .concat(
            body.entries
              .filter((row: { id?: string; showId: string }) => !row.id)
              .map((row: { showId: string }, i: number) => entry(`n${i}`, row.showId)),
          ),
      }
      // Keep request order: rebuild from body.
      current.entries = body.entries.map((row: { id?: string; showId: string }, i: number) =>
        row.id ? current.entries.find((e) => e.id === row.id) ?? entry(row.id, row.showId) : entry(`new-${i}`, row.showId),
      )
      current.entries = body.entries.map((row: LineupEntry | { showId: string }, i: number) =>
        "id" in row && row.id ? ({ ...(current.entries.find((e) => e.id === row.id) ?? entry(row.id, row.showId)), ...row } as LineupEntry) : entry(`new-${i}`, row.showId),
      )
      return json(current)
    }
    if (url.startsWith("/api/upcoming/match") && init?.method === "PUT") return json({ showId: "three", catalogId: "alt" })
    if (url.startsWith("/api/upcoming/match")) {
      return json({ results: [{ catalogId: "alt", title: "Vinland Saga", year: 2027, poster: null }] })
    }
    if (url.startsWith("/api/upcoming")) {
      return json({
        events: [
          {
            showId: "three",
            imdbId: "three",
            title: "Vinland Saga",
            season: 3,
            date: "2027-01-02",
            precision: "day",
            matchOverridden: false,
            catalogId: "three",
          },
        ],
        refreshedAt: "2026-12-29T08:00:00.000Z",
        stale: false,
      })
    }
    return json({})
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
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function renderLineup(hours: 2 | 3 | 4 | 6 = 4) {
  await act(async () => {
    root.render(
      createElement(LineupView, {
        store,
        channel: store.channels![0],
        hours,
        onBack() {},
        onStart() {},
        onAddTitles() {},
        onChooseShelf() {},
      }),
    )
  })
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20))
  })
}

describe("lineup view saves", () => {
  it("PUTs the reordered entries", async () => {
    await renderLineup()
    const handle = host.querySelector('[data-focus="handle-c"]') as HTMLButtonElement
    await act(async () => {
      handle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }))
    })
    const put = apiFetch.mock.calls.find((call) => call[1]?.method === "PUT")
    expect(put).toBeTruthy()
    const body = JSON.parse(String(put![1].body))
    expect(body.entries.map((row: { id: string }) => row.id)).toEqual(["a", "c", "b"])
  })

  it("offers the same undo notice after a reorder and restores the previous order", async () => {
    await renderLineup()
    const handle = host.querySelector('[data-focus="handle-c"]') as HTMLButtonElement
    await act(async () => {
      handle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }))
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })
    expect(host.querySelector(".ns-lineup-notice")?.textContent).toMatch(/Moved Vinland Saga/)
    const undo = host.querySelector('[data-focus="undo"]') as HTMLButtonElement
    expect(undo).not.toBeNull()
    await act(async () => {
      undo.click()
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })
    const puts = apiFetch.mock.calls.filter((call) => call[1]?.method === "PUT")
    const body = JSON.parse(String(puts.at(-1)![1].body))
    expect(body.entries.map((row: { id: string }) => row.id)).toEqual(["a", "b", "c"])
    expect(host.querySelector('[data-key="b"]')).not.toBeNull()
  })

  it("PUTs an inserted show as showId and source", async () => {
    await renderLineup()
    await act(async () => {
      ;(host.querySelector('[data-focus="insert-2"]') as HTMLButtonElement).click()
    })
    const choice = [...host.querySelectorAll(".ns-lineup-choice")].find((el) => el.textContent?.includes("Erased")) as HTMLButtonElement
    await act(async () => {
      choice.click()
    })
    const puts = apiFetch.mock.calls.filter((call) => call[1]?.method === "PUT")
    const body = JSON.parse(String(puts.at(-1)![1].body))
    expect(body.entries[2]).toEqual({ showId: "four", source: "channel" })
  })

  it("PUTs a swap as a new batch", async () => {
    await renderLineup()
    await act(async () => {
      ;(host.querySelector('[data-focus="swap-b"]') as HTMLButtonElement).click()
    })
    const choice = [...host.querySelectorAll(".ns-lineup-choice")].find((el) => el.textContent?.includes("Vinland")) as HTMLButtonElement
    await act(async () => {
      choice.click()
    })
    const puts = apiFetch.mock.calls.filter((call) => call[1]?.method === "PUT")
    const body = JSON.parse(String(puts.at(-1)![1].body))
    expect(body.entries[1]).toEqual({ showId: "three", source: "channel" })
  })

  it("PUTs a removal without the dropped row", async () => {
    await renderLineup()
    await act(async () => {
      ;(host.querySelector('[data-focus="remove-b"]') as HTMLButtonElement).click()
    })
    const put = apiFetch.mock.calls.find((call) => call[1]?.method === "PUT")
    const body = JSON.parse(String(put![1].body))
    expect(body.entries.map((row: { id: string }) => row.id)).toEqual(["a", "c"])
  })

  it("refetches the lineup as soon as lineupHours changes", async () => {
    await renderLineup(4)
    const gets = () => apiFetch.mock.calls.filter((call) => String(call[0]).startsWith("/api/lineup") && call[1]?.method !== "PUT").length
    const before = gets()
    expect(before).toBeGreaterThan(0)
    current = {
      ...current,
      revision: 2,
      entries: [entry("a", "one", "playing"), entry("b", "two")],
    }
    await renderLineup(2)
    expect(gets()).toBeGreaterThan(before)
    expect(host.textContent).toContain("Next 2 hours")
    expect(host.querySelector('[data-key="c"]')).toBeNull()
    expect(host.textContent).toContain("Death Note")
  })

  it("clears the success notice when a save fails", async () => {
    await renderLineup()
    apiFetch.mockImplementation(async (input: unknown, init?: RequestInit) => {
      const url = String(input)
      if (url.startsWith("/api/lineup") && (!init || init.method === undefined || init.method === "GET")) return json(current)
      if (url === "/api/lineup" && init?.method === "PUT") return json({ error: "save failed" }, 500)
      if (url.startsWith("/api/upcoming")) return json({ events: [], refreshedAt: null, stale: false })
      return json({})
    })
    await act(async () => {
      ;(host.querySelector('[data-focus="remove-b"]') as HTMLButtonElement).click()
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })
    expect(host.textContent).toContain("Couldn't save this lineup")
    expect(host.querySelector(".ns-lineup-notice")).toBeNull()
    expect(host.querySelector('[data-focus="undo"]')).toBeNull()
    expect(host.querySelector('[data-key="b"]')).not.toBeNull()
  })

  it("shows the current lineup after a 409 and does not keep the rejected edit", async () => {
    await renderLineup()
    current = { ...current, revision: 9, entries: [entry("a", "one", "playing"), entry("z", "four")] }
    await act(async () => {
      ;(host.querySelector('[data-focus="remove-b"]') as HTMLButtonElement).click()
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(host.textContent).toContain("This lineup changed on another device")
    expect(host.textContent).toContain("Erased")
    expect(host.querySelector('[data-key="b"]')).toBeNull()
  })
})

describe("fix match", () => {
  it("searches, saves a catalog id, and can restore automatic matching", async () => {
    const notices: string[] = []
    await act(async () => {
      root.render(createElement(UpcomingPanel, { store, now: new Date("2026-12-29T19:00:00Z"), onNotice: (text) => notices.push(text) }))
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })
    const more = host.querySelector(".ns-up-more") as HTMLButtonElement
    await act(async () => {
      more.click()
    })
    const fix = [...host.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent === "Fix match") as HTMLButtonElement
    await act(async () => {
      fix.click()
    })
    expect(host.textContent).toContain("Type a title to search.")
    expect(host.textContent).not.toContain('No shows match ""')
    const search = host.querySelector("#lt-match-search") as HTMLInputElement
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
      setter?.call(search, "Vinland")
      search.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 250))
    })
    const hit = host.querySelector('[data-match="alt"]') as HTMLButtonElement
    await act(async () => {
      hit.click()
    })
    await act(async () => {
      ;(host.querySelector('[data-action="save-match"]') as HTMLButtonElement).click()
    })
    const put = apiFetch.mock.calls.find((call) => String(call[0]).includes("/api/upcoming/match/three") && call[1]?.method === "PUT")
    expect(JSON.parse(String(put![1].body))).toEqual({ catalogId: "alt" })
    expect(notices.at(-1)).toMatch(/Matched/)
  })

  it("lets undo restore automatic matching after a match hides the upcoming row", async () => {
    let matched = false
    apiFetch.mockImplementation(async (input: unknown, init?: RequestInit) => {
      const url = String(input)
      if (url.startsWith("/api/lineup") && (!init || init.method === undefined || init.method === "GET")) return json(current)
      if (url.startsWith("/api/upcoming/match") && init?.method === "PUT") {
        const body = JSON.parse(String(init.body))
        matched = body.catalogId !== null
        return json({ showId: "three", catalogId: body.catalogId })
      }
      if (url.startsWith("/api/upcoming/match")) {
        return json({ results: [{ catalogId: "alt", title: "Something else", year: 2027, poster: null }] })
      }
      if (url.startsWith("/api/upcoming")) {
        return json({
          events: matched
            ? []
            : [
                {
                  showId: "three",
                  imdbId: "three",
                  title: "Vinland Saga",
                  season: 3,
                  date: "2027-01-02",
                  precision: "day",
                  matchOverridden: false,
                  catalogId: "three",
                },
              ],
          refreshedAt: "2026-12-29T08:00:00.000Z",
          stale: false,
        })
      }
      return json({})
    })
    await renderLineup()
    const more = host.querySelector(".ns-up-more") as HTMLButtonElement
    await act(async () => {
      more.click()
    })
    const fix = [...host.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent === "Fix match") as HTMLButtonElement
    await act(async () => {
      fix.click()
    })
    const search = host.querySelector("#lt-match-search") as HTMLInputElement
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
      setter?.call(search, "Vinland")
      search.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 250))
    })
    await act(async () => {
      ;(host.querySelector('[data-match="alt"]') as HTMLButtonElement).click()
    })
    await act(async () => {
      ;(host.querySelector('[data-action="save-match"]') as HTMLButtonElement).click()
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })
    expect(host.textContent).toContain("Matched Vinland Saga")
    expect(host.querySelector(".ns-up-event")).toBeNull()
    const undo = host.querySelector('[data-focus="undo"]') as HTMLButtonElement
    expect(undo).not.toBeNull()
    await act(async () => {
      undo.click()
    })
    await act(async () => {
      await Promise.resolve()
    })
    const puts = apiFetch.mock.calls.filter((call) => String(call[0]).includes("/api/upcoming/match/three") && call[1]?.method === "PUT")
    expect(JSON.parse(String(puts.at(-1)![1].body))).toEqual({ catalogId: null })
  })

  it("keeps a same-day season start and finale distinct", async () => {
    const start: UpcomingEvent = {
      showId: "three",
      imdbId: "three",
      title: "Vinland Saga",
      season: 3,
      date: "2027-01-02",
      precision: "day",
      matchOverridden: false,
      catalogId: "three",
    }
    const finale: UpcomingEvent = { ...start, finale: true }
    expect(eventKey(start)).not.toBe(eventKey(finale))

    const errors: string[] = []
    const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(" "))
    })
    apiFetch.mockImplementation(async (input: unknown) => {
      const url = String(input)
      if (url.startsWith("/api/upcoming")) {
        return json({ events: [start, finale], refreshedAt: "2026-12-29T08:00:00.000Z", stale: false })
      }
      return json({ results: [] })
    })
    await act(async () => {
      root.render(createElement(UpcomingPanel, { store, now: new Date("2026-12-29T19:00:00Z"), onNotice() {} }))
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })
    const menus = [...host.querySelectorAll(".ns-up-more")]
    expect(menus).toHaveLength(2)
    await act(async () => {
      ;(menus[0] as HTMLButtonElement).click()
    })
    const fix = [...host.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent === "Fix match") as HTMLButtonElement
    await act(async () => {
      fix.click()
    })
    expect(host.querySelectorAll(".ns-match")).toHaveLength(1)
    expect(errors.some((line) => /same key|unique "key"/i.test(line))).toBe(false)
    spy.mockRestore()
  })
})
