/** @vitest-environment jsdom */

import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { TmdbKeyField } from "@/components/tmdb-key-field"

const apiFetch = vi.fn()
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  apiFetch: (...args: unknown[]) => apiFetch(...args),
}))

let root: Root
let host: HTMLDivElement
let keySet = false

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  keySet = false
  apiFetch.mockReset()
  apiFetch.mockImplementation(async (_input: unknown, init?: RequestInit) => {
    if (!init || init.method === undefined || init.method === "GET") {
      return Response.json({ policy: { lineupHours: 4, tmdbKeySet: keySet } })
    }
    const body = JSON.parse(String(init.body))
    if (body.tmdbKey === "bad") return Response.json({ error: "invalid_tmdb_key" }, { status: 400 })
    if (body.tmdbKey === "slow") {
      await new Promise((r) => setTimeout(r, 40))
    }
    keySet = body.tmdbKey !== ""
    return Response.json({ policy: { lineupHours: 4, tmdbKeySet: keySet } })
  })
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function render() {
  await act(async () => {
    root.render(createElement(TmdbKeyField))
  })
  await act(async () => {
    await Promise.resolve()
  })
}

describe("TMDB key field", () => {
  it("starts empty with a disabled Save until something is typed", async () => {
    await render()
    expect(host.textContent).toContain("TMDB key")
    expect(host.textContent).toContain("optional")
    expect(host.textContent).toContain("only needed if upcoming dates stop loading")
    const save = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Save")) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    const input = host.querySelector("input") as HTMLInputElement
    expect(input.type).toBe("password")
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
      setter?.call(input, "abc")
      input.dispatchEvent(new Event("input", { bubbles: true }))
      input.dispatchEvent(new Event("change", { bubbles: true }))
    })
    expect(save.disabled).toBe(false)
  })

  it("shows key saved with replace and remove, never the key", async () => {
    keySet = true
    await render()
    expect(host.textContent).toContain("key saved")
    expect(host.textContent).toContain("replace")
    expect(host.textContent).toContain("remove")
    expect(host.querySelector("input")).toBeNull()
    expect(host.textContent).not.toContain("secret")
    const actions = host.querySelector(".ns-tmdb-actions") as HTMLElement
    expect(actions).not.toBeNull()
    expect([...actions.querySelectorAll("button")].map((button) => button.textContent)).toEqual(["replace", "remove"])
    expect(actions.previousElementSibling?.textContent).toBe("key saved")
  })

  it("keeps the typed value and shows that the key didn't work", async () => {
    await render()
    const input = host.querySelector("input") as HTMLInputElement
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
      setter?.call(input, "bad")
      input.dispatchEvent(new Event("input", { bubbles: true }))
      input.dispatchEvent(new Event("change", { bubbles: true }))
    })
    const save = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Save")) as HTMLButtonElement
    await act(async () => {
      save.click()
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(host.textContent).toContain("that key didn't work")
    expect((host.querySelector("input") as HTMLInputElement).value).toBe("bad")
  })

  it("disables the field and shows a spinner while saving", async () => {
    await render()
    const input = host.querySelector("input") as HTMLInputElement
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
      setter?.call(input, "slow")
      input.dispatchEvent(new Event("input", { bubbles: true }))
      input.dispatchEvent(new Event("change", { bubbles: true }))
    })
    const save = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Save")) as HTMLButtonElement
    await act(async () => {
      save.click()
    })
    expect((host.querySelector("input") as HTMLInputElement).disabled).toBe(true)
    expect(host.querySelector(".animate-spin")).not.toBeNull()
    await act(async () => {
      await new Promise((r) => setTimeout(r, 60))
    })
    expect(host.textContent).toContain("key saved")
  })

  it("remove sends an empty tmdbKey", async () => {
    keySet = true
    await render()
    const remove = [...host.querySelectorAll("button")].find((b) => b.textContent === "remove") as HTMLButtonElement
    await act(async () => {
      remove.click()
    })
    await act(async () => {
      await Promise.resolve()
    })
    const put = apiFetch.mock.calls.find((call) => call[1]?.method === "PUT")
    expect(JSON.parse(String(put![1].body))).toEqual({ tmdbKey: "" })
    expect(host.querySelector("input")).not.toBeNull()
  })
})
