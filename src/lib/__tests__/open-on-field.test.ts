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

const two = {
  displays: [
    { id: "HDMI-1", label: "HDMI-1", primary: true },
    { id: "DP-1", label: "DP-1", primary: false },
  ],
  openOn: null as string | null,
}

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

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function choose(select: HTMLSelectElement, value: string) {
  await act(async () => {
    select.value = value
    select.dispatchEvent(new Event("change", { bubbles: true }))
  })
}

describe("OpenOnField", () => {
  it("lists Automatic, then each display, with · main on the primary", async () => {
    fetchDisplays.mockResolvedValue(two)
    await render()
    const options = [...host.querySelectorAll("option")].map((option) => option.textContent)
    expect(options).toEqual(["Automatic", "HDMI-1 · main", "DP-1"])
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
      "Automatic",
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
      "Automatic",
      "HDMI-1 · main",
      "DP-2",
    ])
    expect(host.textContent).toContain("Not connected, using automatic")
  })

  it("saves as soon as the select changes", async () => {
    fetchDisplays.mockResolvedValue(two)
    saveOpenOn.mockResolvedValue({ ...two, openOn: "DP-1" })
    await render()
    const select = host.querySelector("select") as HTMLSelectElement
    await choose(select, "DP-1")
    await act(async () => {
      await Promise.resolve()
    })
    expect(saveOpenOn).toHaveBeenCalledWith("DP-1")
  })

  it("shows only Automatic when the display list is empty", async () => {
    fetchDisplays.mockResolvedValue({ displays: [], openOn: null })
    await render()
    expect(host.textContent).toContain("Open on")
    expect([...host.querySelectorAll("option")].map((option) => option.textContent)).toEqual(["Automatic"])
    expect((host.querySelector("select") as HTMLSelectElement).disabled).toBe(false)
  })

  it("reverts the select and shows a generic save error", async () => {
    fetchDisplays.mockResolvedValue(two)
    saveOpenOn.mockRejectedValue(new Error("openOn must be a display id or null"))
    await render()
    const select = host.querySelector("select") as HTMLSelectElement
    await choose(select, "DP-1")
    await act(async () => {
      await Promise.resolve()
    })
    expect(select.value).toBe("")
    expect(host.textContent).toContain("Couldn't save, try again")
    expect(host.textContent).not.toContain("openOn must be a display id or null")
    expect(host.textContent).toContain("Not saved:")
  })

  it("keeps the latest choice when a slower earlier save finishes later", async () => {
    fetchDisplays.mockResolvedValue(two)
    const first = deferred<typeof two>()
    const second = deferred<typeof two>()
    saveOpenOn.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise)
    await render()
    const select = host.querySelector("select") as HTMLSelectElement
    await choose(select, "HDMI-1")
    await choose(select, "DP-1")
    expect(select.value).toBe("DP-1")
    expect(saveOpenOn).toHaveBeenCalledTimes(1)
    expect(saveOpenOn).toHaveBeenCalledWith("HDMI-1")
    await act(async () => {
      first.resolve({ ...two, openOn: "HDMI-1" })
      await Promise.resolve()
    })
    expect(select.value).toBe("DP-1")
    await act(async () => {
      second.resolve({ ...two, openOn: "DP-1" })
      await Promise.resolve()
    })
    expect(select.value).toBe("DP-1")
    expect(host.textContent).not.toContain("Couldn't save, try again")
  })

  it("ignores a stale 400 that arrives after a newer save succeeded", async () => {
    fetchDisplays.mockResolvedValue(two)
    const first = deferred<typeof two>()
    const second = deferred<typeof two>()
    saveOpenOn.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise)
    await render()
    const select = host.querySelector("select") as HTMLSelectElement
    await choose(select, "HDMI-1")
    await choose(select, "DP-1")
    expect(select.value).toBe("DP-1")
    await act(async () => {
      first.reject(new Error("openOn must be a display id or null"))
      await Promise.resolve()
    })
    expect(select.value).toBe("DP-1")
    expect(host.textContent).not.toContain("Couldn't save, try again")
    await act(async () => {
      second.resolve({ ...two, openOn: "DP-1" })
      await Promise.resolve()
    })
    expect(select.value).toBe("DP-1")
    expect(host.textContent).not.toContain("Couldn't save, try again")
    expect(host.textContent).not.toContain("Not saved:")
  })

  it("reverts to the earlier saved value when the latest save fails", async () => {
    fetchDisplays.mockResolvedValue(two)
    const first = deferred<typeof two>()
    const second = deferred<typeof two>()
    saveOpenOn.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise)
    await render()
    const select = host.querySelector("select") as HTMLSelectElement
    await choose(select, "HDMI-1")
    await choose(select, "DP-1")
    expect(select.value).toBe("DP-1")
    await act(async () => {
      first.resolve({ ...two, openOn: "HDMI-1" })
      await Promise.resolve()
    })
    expect(select.value).toBe("DP-1")
    await act(async () => {
      second.reject(new Error("openOn must be a display id or null"))
      await Promise.resolve()
    })
    expect(select.value).toBe("HDMI-1")
    expect(host.textContent).toContain("Couldn't save, try again")
    expect(host.textContent).toContain("Not saved:")
  })

  it("sends PUTs one at a time, waiting for the in-flight save", async () => {
    fetchDisplays.mockResolvedValue(two)
    const first = deferred<typeof two>()
    const second = deferred<typeof two>()
    saveOpenOn.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise)
    await render()
    const select = host.querySelector("select") as HTMLSelectElement
    await choose(select, "HDMI-1")
    await choose(select, "DP-1")
    expect(saveOpenOn.mock.calls.map((call) => call[0])).toEqual(["HDMI-1"])
    await act(async () => {
      first.resolve({ ...two, openOn: "HDMI-1" })
      await Promise.resolve()
    })
    expect(saveOpenOn.mock.calls.map((call) => call[0])).toEqual(["HDMI-1", "DP-1"])
    await act(async () => {
      second.resolve({ ...two, openOn: "DP-1" })
      await Promise.resolve()
    })
    expect(select.value).toBe("DP-1")
  })
})
