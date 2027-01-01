/** @vitest-environment jsdom */

import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { OpenOnField } from "@/components/open-on-field"

const fetchDisplays = vi.fn()
const saveOpenOn = vi.fn()
vi.mock("@/lib/displays-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/displays-client")>()),
  fetchDisplays: (...args: unknown[]) => fetchDisplays(...args),
  saveOpenOn: (...args: unknown[]) => saveOpenOn(...args),
}))

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  fetchDisplays.mockReset()
  saveOpenOn.mockReset()
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function render() {
  await act(async () => {
    root.render(createElement(OpenOnField))
  })
  await act(async () => {
    await Promise.resolve()
  })
}

describe("OpenOnField", () => {
  it("lists automatic, then each display, with · main on the primary", async () => {
    fetchDisplays.mockResolvedValue({
      displays: [
        { id: "HDMI-1", label: "HDMI-1", primary: true },
        { id: "DP-1", label: "DP-1", primary: false },
      ],
      openOn: null,
    })
    await render()
    const options = [...host.querySelectorAll("option")].map((option) => option.textContent)
    expect(options).toEqual(["automatic", "HDMI-1 · main", "DP-1"])
    expect((host.querySelector("select") as HTMLSelectElement).value).toBe("")
  })

  it("still shows the row with one display", async () => {
    fetchDisplays.mockResolvedValue({
      displays: [{ id: "eDP-1", label: "Built-in Display", primary: true }],
      openOn: null,
    })
    await render()
    expect(host.textContent).toContain("Open on")
    expect([...host.querySelectorAll("option")].map((option) => option.textContent)).toEqual([
      "automatic",
      "Built-in Display · main",
    ])
  })

  it("keeps a disconnected id selected and shows the muted line", async () => {
    fetchDisplays.mockResolvedValue({
      displays: [{ id: "HDMI-1", label: "HDMI-1", primary: true }],
      openOn: "DP-2",
    })
    await render()
    const select = host.querySelector("select") as HTMLSelectElement
    expect(select.value).toBe("DP-2")
    expect([...select.querySelectorAll("option")].map((option) => option.textContent)).toEqual([
      "automatic",
      "HDMI-1 · main",
      "DP-2",
    ])
    expect(host.textContent).toContain("not connected, using automatic")
  })

  it("saves as soon as the select changes", async () => {
    fetchDisplays.mockResolvedValue({
      displays: [
        { id: "HDMI-1", label: "HDMI-1", primary: true },
        { id: "DP-1", label: "DP-1", primary: false },
      ],
      openOn: null,
    })
    saveOpenOn.mockResolvedValue({
      displays: [
        { id: "HDMI-1", label: "HDMI-1", primary: true },
        { id: "DP-1", label: "DP-1", primary: false },
      ],
      openOn: "DP-1",
    })
    await render()
    const select = host.querySelector("select") as HTMLSelectElement
    await act(async () => {
      select.value = "DP-1"
      select.dispatchEvent(new Event("change", { bubbles: true }))
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(saveOpenOn).toHaveBeenCalledWith("DP-1")
  })

  it("shows only automatic when the display list is empty", async () => {
    fetchDisplays.mockResolvedValue({ displays: [], openOn: null })
    await render()
    expect(host.textContent).toContain("Open on")
    expect([...host.querySelectorAll("option")].map((option) => option.textContent)).toEqual(["automatic"])
    expect((host.querySelector("select") as HTMLSelectElement).disabled).toBe(false)
  })

  it("reverts the select and shows the PUT error", async () => {
    fetchDisplays.mockResolvedValue({
      displays: [
        { id: "HDMI-1", label: "HDMI-1", primary: true },
        { id: "DP-1", label: "DP-1", primary: false },
      ],
      openOn: null,
    })
    saveOpenOn.mockRejectedValue(new Error("openOn must be a display id or null"))
    await render()
    const select = host.querySelector("select") as HTMLSelectElement
    await act(async () => {
      select.value = "DP-1"
      select.dispatchEvent(new Event("change", { bubbles: true }))
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(select.value).toBe("")
    expect(host.textContent).toContain("openOn must be a display id or null")
    expect(host.textContent).toContain("Not saved:")
  })
})
