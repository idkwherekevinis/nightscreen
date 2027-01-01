import { afterEach, describe, expect, it, vi } from "vitest"
import {
  displayOptionLabel,
  fetchDisplays,
  isOpenOnDisconnected,
  openOnChoices,
  readDisplaysResponse,
  saveOpenOn,
} from "@/lib/displays-client"
import { mockDisplaysState, resetDisplaysMock } from "@/lib/displays-mock"

const apiFetch = vi.fn()
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  apiFetch: (...args: unknown[]) => apiFetch(...args),
}))

const two = [
  { id: "HDMI-1", label: "HDMI-1", primary: true },
  { id: "DP-1", label: "DP-1", primary: false },
]

afterEach(() => {
  apiFetch.mockReset()
  resetDisplaysMock()
  delete process.env.NEXT_PUBLIC_NIGHTSCREEN_DISPLAYS_MOCK
})

describe("display labels", () => {
  it("suffixes the primary display with · main", () => {
    expect(displayOptionLabel(two[0]!)).toBe("HDMI-1 · main")
    expect(displayOptionLabel(two[1]!)).toBe("DP-1")
  })

  it("lists automatic first, then each display", () => {
    expect(openOnChoices(two, null)).toEqual([
      { value: "", label: "Automatic" },
      { value: "HDMI-1", label: "HDMI-1 · main" },
      { value: "DP-1", label: "DP-1" },
    ])
  })

  it("still lists automatic and the one screen", () => {
    expect(openOnChoices([{ id: "eDP-1", label: "Built-in Display", primary: true }], null)).toEqual([
      { value: "", label: "Automatic" },
      { value: "eDP-1", label: "Built-in Display · main" },
    ])
  })

  it("lists only automatic when enumeration returns no displays", () => {
    expect(openOnChoices([], null)).toEqual([{ value: "", label: "Automatic" }])
  })
})

describe("disconnected openOn", () => {
  it("is disconnected only when the saved id is missing from the list", () => {
    expect(isOpenOnDisconnected(two, null)).toBe(false)
    expect(isOpenOnDisconnected(two, "HDMI-1")).toBe(false)
    expect(isOpenOnDisconnected(two, "DP-2")).toBe(true)
    expect(isOpenOnDisconnected([], "DP-2")).toBe(true)
  })

  it("keeps a missing saved id selected and shows the id as its label", () => {
    expect(openOnChoices(two, "DP-2")).toEqual([
      { value: "", label: "Automatic" },
      { value: "HDMI-1", label: "HDMI-1 · main" },
      { value: "DP-1", label: "DP-1" },
      { value: "DP-2", label: "DP-2" },
    ])
  })
})

describe("readDisplaysResponse", () => {
  it("reads the confirmed API shape, including an empty list", () => {
    expect(readDisplaysResponse({ displays: two, openOn: "DP-1" })).toEqual({ displays: two, openOn: "DP-1" })
    expect(readDisplaysResponse({ displays: two, openOn: null })).toEqual({ displays: two, openOn: null })
    expect(readDisplaysResponse({ displays: [], openOn: "DP-2" })).toEqual({ displays: [], openOn: "DP-2" })
  })
})

describe("displays client", () => {
  it("GETs /api/displays", async () => {
    apiFetch.mockResolvedValue(Response.json({ displays: two, openOn: null }))
    await expect(fetchDisplays()).resolves.toEqual({ displays: two, openOn: null })
    expect(apiFetch).toHaveBeenCalledWith("/api/displays", { cache: "no-store" })
  })

  it("treats an empty displays list as a successful load", async () => {
    apiFetch.mockResolvedValue(Response.json({ displays: [], openOn: null }))
    await expect(fetchDisplays()).resolves.toEqual({ displays: [], openOn: null })
  })

  it("PUTs openOn and reads the same shape back", async () => {
    apiFetch.mockResolvedValue(Response.json({ displays: two, openOn: "DP-1" }))
    await expect(saveOpenOn("DP-1")).resolves.toEqual({ displays: two, openOn: "DP-1" })
    expect(apiFetch).toHaveBeenCalledWith(
      "/api/displays",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ openOn: "DP-1" }),
      }),
    )
  })

  it("surfaces a 400 error string from PUT", async () => {
    apiFetch.mockResolvedValue(Response.json({ error: "openOn must be a display id or null" }, { status: 400 }))
    await expect(saveOpenOn("")).rejects.toThrow("openOn must be a display id or null")
  })
})

describe("displays mock fixtures", () => {
  it("covers two displays, one display, empty, long labels, save error, and a saved-but-disconnected id", () => {
    expect(mockDisplaysState("two").displays).toHaveLength(2)
    expect(mockDisplaysState("one").displays).toHaveLength(1)
    expect(mockDisplaysState("empty")).toEqual({ displays: [], openOn: null })
    expect(mockDisplaysState("long").displays[0]?.label.length).toBeGreaterThan(40)
    expect(mockDisplaysState("error").displays).toHaveLength(2)
    const gone = mockDisplaysState("disconnected")
    expect(isOpenOnDisconnected(gone.displays, gone.openOn)).toBe(true)
    expect(gone.openOn).toBe("DP-2")
  })
})
