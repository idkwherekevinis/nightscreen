/** @vitest-environment jsdom */

import { act, createElement, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ChannelName } from "@/components/channel-name"
import { Channels } from "@/components/channels"
import { DEFAULT_STORE, type AppStore } from "@/lib/types"

const apiFetch = vi.fn()
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  apiFetch: (...args: unknown[]) => apiFetch(...args),
}))

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  apiFetch.mockReset()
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

function nameButton(label = "Rename Comfy") {
  return host.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement
}

function field() {
  return host.querySelector("input.ns-channel-name-input") as HTMLInputElement
}

async function openEditor(label = "Rename Comfy") {
  await act(async () => {
    nameButton(label).click()
  })
  return field()
}

async function type(value: string) {
  const input = field()
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
    setter?.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

describe("ChannelName", () => {
  it("saves on Enter", async () => {
    const onSave = vi.fn(async () => undefined)
    await render(createElement(ChannelName, { name: "Comfy", onSave }))
    const input = await openEditor()
    expect(input.value).toBe("Comfy")
    expect(input.selectionStart).toBe(0)
    expect(input.selectionEnd).toBe("Comfy".length)
    await type("Cozy")
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    })
    expect(onSave).toHaveBeenCalledExactlyOnceWith("Cozy")
    expect(nameButton("Rename Cozy").textContent).toBe("Cozy")
  })

  it("saves on blur", async () => {
    const onSave = vi.fn(async () => undefined)
    await render(createElement(ChannelName, { name: "Comfy", onSave }))
    const input = await openEditor()
    await type("Night")
    await act(async () => {
      input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }))
    })
    expect(onSave).toHaveBeenCalledExactlyOnceWith("Night")
    expect(nameButton("Rename Night").textContent).toBe("Night")
  })

  it("cancels on Esc and restores the old name", async () => {
    const onSave = vi.fn(async () => undefined)
    await render(createElement(ChannelName, { name: "Comfy", onSave }))
    const input = await openEditor()
    await type("Nope")
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    })
    expect(onSave).not.toHaveBeenCalled()
    expect(nameButton().textContent).toBe("Comfy")
    expect(document.activeElement).toBe(nameButton())
  })

  it("reverts an empty or whitespace-only name without saving", async () => {
    const onSave = vi.fn(async () => undefined)
    await render(createElement(ChannelName, { name: "Comfy", onSave }))
    const input = await openEditor()
    await type("   ")
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    })
    expect(onSave).not.toHaveBeenCalled()
    expect(nameButton().textContent).toBe("Comfy")
  })

  it("puts the old name back when save fails", async () => {
    const onSave = vi.fn(async () => {
      throw new Error("You already have a channel called “Action”")
    })
    await render(createElement(ChannelName, { name: "Comfy", onSave }))
    const input = await openEditor()
    await type("Action")
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    })
    expect(onSave).toHaveBeenCalledExactlyOnceWith("Action")
    expect(nameButton().textContent).toBe("Comfy")
  })
})

function sampleStore(activeChannelId: string | null = null): AppStore {
  return {
    ...DEFAULT_STORE,
    channels: [
      { id: "ch-comfy", name: "Comfy", showIds: [] },
      { id: "ch-action", name: "Action", showIds: [] },
    ],
    runtime: { ...DEFAULT_STORE.runtime, activeChannelId },
  }
}

function Panel({
  onError,
  activeChannelId = null,
}: {
  onError: (message: string | null) => void
  activeChannelId?: string | null
}) {
  const [store, setStore] = useState(() => sampleStore(activeChannelId))
  return createElement(Channels, { store, onStore: setStore, onError })
}

function sidebarName(label: string) {
  const chips = [...host.querySelectorAll('[role="radio"]')]
  const chip = chips.find((el) => el.textContent?.includes(label))
  return chip?.querySelector(".ns-channel-name") as HTMLElement
}

describe("Channels rename", () => {
  it("switches to an inactive channel instead of editing its name", async () => {
    apiFetch.mockResolvedValue(Response.json(sampleStore("ch-comfy")))
    await render(createElement(Panel, { onError: vi.fn() }))
    expect(nameButton()).toBeNull()
    await act(async () => {
      sidebarName("Comfy").click()
    })
    expect(apiFetch).toHaveBeenCalledWith(
      "/api/tv",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ action: "channel", channelId: "ch-comfy", now: false }),
      }),
    )
    expect(field()).toBeNull()
    expect(host.querySelector('[aria-checked="true"]')?.textContent).toContain("Comfy")
  })

  it("starts editing when the active channel name is clicked", async () => {
    await render(createElement(Panel, { onError: vi.fn(), activeChannelId: "ch-comfy" }))
    const input = await openEditor()
    expect(input.value).toBe("Comfy")
    expect(apiFetch).not.toHaveBeenCalled()
  })

  it("still edits from the Edit channels list", async () => {
    await render(createElement(Panel, { onError: vi.fn() }))
    const edit = [...host.querySelectorAll("button")].find((el) => el.textContent?.includes("Edit channels"))
    await act(async () => {
      edit!.click()
    })
    const input = await openEditor()
    expect(input.value).toBe("Comfy")
    expect(apiFetch).not.toHaveBeenCalled()
  })

  it("PATCHes /api/channels/:id with {name} and keeps the new name", async () => {
    apiFetch.mockResolvedValue(
      Response.json({
        ...sampleStore("ch-comfy"),
        channels: [
          { id: "ch-comfy", name: "Cozy", showIds: [] },
          { id: "ch-action", name: "Action", showIds: [] },
        ],
      }),
    )
    const onError = vi.fn()
    await render(createElement(Panel, { onError, activeChannelId: "ch-comfy" }))
    const input = await openEditor()
    await type("Cozy")
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    })
    expect(apiFetch).toHaveBeenCalledWith(
      "/api/channels/ch-comfy",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ name: "Cozy" }),
      }),
    )
    expect(host.textContent).toContain("Cozy")
    expect(onError).toHaveBeenCalledWith(null)
  })

  it("reverts the name and reports the error when PATCH fails", async () => {
    apiFetch.mockResolvedValue(Response.json({ error: "Channel not found" }, { status: 404 }))
    const errors: (string | null)[] = []
    await render(
      createElement(Panel, { onError: (message) => errors.push(message), activeChannelId: "ch-comfy" }),
    )
    const input = await openEditor()
    await type("Cozy")
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    })
    expect(nameButton().textContent).toBe("Comfy")
    expect(errors).toContain("Channel not found")
  })
})
