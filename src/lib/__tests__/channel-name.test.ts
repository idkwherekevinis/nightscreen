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

function sampleStore(): AppStore {
  return {
    ...DEFAULT_STORE,
    channels: [{ id: "ch-comfy", name: "Comfy", showIds: [] }],
  }
}

function Panel({ onError }: { onError: (message: string | null) => void }) {
  const [store, setStore] = useState(sampleStore)
  return createElement(Channels, { store, onStore: setStore, onError })
}

describe("Channels rename", () => {
  it("PATCHes /api/channels/:id with {name} and keeps the new name", async () => {
    apiFetch.mockResolvedValue(
      Response.json({
        ...sampleStore(),
        channels: [{ id: "ch-comfy", name: "Cozy", showIds: [] }],
      }),
    )
    const onError = vi.fn()
    await render(createElement(Panel, { onError }))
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
    await render(createElement(Panel, { onError: (message) => errors.push(message) }))
    const input = await openEditor()
    await type("Cozy")
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    })
    expect(nameButton().textContent).toBe("Comfy")
    expect(errors).toContain("Channel not found")
  })
})
